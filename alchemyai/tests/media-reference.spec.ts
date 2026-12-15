// Medios por referencia (POST /public/v1/upload-by-reference): la ruta, el
// registro sin copia y que ningún flujo borre, reemplace ni normalice el
// archivo original. Sin base, red ni almacenamiento reales.
import 'reflect-metadata';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';

const mockStorage = {
  uploadSimple: jest.fn(),
  uploadFile: jest.fn(),
  uploadStream: jest.fn(),
  removeFile: jest.fn(),
  signDownloadUrl: jest.fn(async (key: string) => `https://signed/${key}`),
  signUploadUrl: jest.fn(async (key: string) => `https://signed-put/${key}`),
};
const mockProcessor = {
  submit: jest.fn(async () => 'job-1'),
  status: jest.fn(),
};

jest.mock('@gitroom/nestjs-libraries/upload/upload.factory', () => ({
  UploadFactory: {
    createStorage: () => mockStorage,
    createProcessor: () => mockProcessor,
  },
}));
jest.mock('@gitroom/nestjs-libraries/openai/openai.service', () => ({
  OpenaiService: class {},
}));
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/subscriptions/subscription.service',
  () => ({ SubscriptionService: class {} })
);
jest.mock('@gitroom/nestjs-libraries/videos/video.manager', () => ({
  VideoManager: class {},
}));
jest.mock('nestjs-temporal-core', () => ({ TemporalService: class {} }));
jest.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: {},
}));
jest.mock('@gitroom/nestjs-libraries/dtos/webhooks/ssrf.safe.dispatcher', () => ({
  getSsrfSafeDispatcher: () => undefined,
}));
jest.mock('@sentry/nestjs', () => ({ metrics: { count: jest.fn() } }));
// solo ESM, y una referencia nunca se olfatea: no se descarga
jest.mock('file-type', () => ({ fileTypeStream: jest.fn() }));

import { MediaService } from '@gitroom/nestjs-libraries/database/prisma/media/media.service';
import { MediaRepository } from '@gitroom/nestjs-libraries/database/prisma/media/media.repository';
import { PublicMediaReferenceController } from '@gitroom/backend/public-api/routes/v1/public.media.reference.controller';
import { MediaDto } from '@gitroom/nestjs-libraries/dtos/media/media.dto';
import {
  isAllowedUploadPath,
  isMediaReferenceUrl,
  mediaReferenceOrigins,
} from '@gitroom/helpers/utils/valid.url.path';

const BUCKET = 'https://pub-bucket.r2.dev';
const ORIGINAL = `${BUCKET}/moodboard/cliente-1/placa-01.png`;

type Row = Record<string, any>;

// Prisma falso: solo lo que usa MediaRepository
function fakePrisma(rows: Row[] = []) {
  const media = {
    create: jest.fn(async ({ data, select }: { data: Row; select?: Row }) => {
      const row: Row = {
        id: `media-${rows.length + 1}`,
        organizationId: data.organization.connect.id,
        thumbnail: null,
        alt: null,
        status: 'ready',
        isReference: false,
        deletedAt: null,
        ...data,
      };
      delete row.organization;
      rows.push(row);
      return select
        ? Object.fromEntries(Object.keys(select).map((k) => [k, row[k]]))
        : row;
    }),
    // copias, como Prisma: quien leyó antes no ve los cambios de después
    update: jest.fn(async ({ where, data }: { where: Row; data: Row }) => {
      const row = rows.find((r) => r.id === where.id);
      Object.assign(row!, data);
      return { ...row };
    }),
    findUnique: jest.fn(async ({ where }: { where: Row }) => {
      const row = rows.find((r) => r.id === where.id);
      return row ? { ...row } : null;
    }),
    findFirst: jest.fn(async ({ where }: { where: Row }) => {
      const row = rows.find((r) => r.id === where.id);
      return row ? { ...row } : null;
    }),
    delete: jest.fn(),
    deleteMany: jest.fn(),
  };
  return { rows, media, repository: new MediaRepository({ model: { media } } as any) };
}

function makeService(rows: Row[] = []) {
  const db = fakePrisma(rows);
  const service = new MediaService(
    db.repository,
    {} as any,
    {} as any,
    {} as any,
    { client: { getRawClient: (): null => null } } as any
  );
  return { ...db, service };
}

function headResponse(status: number, headers: Record<string, string>) {
  return new Response(null, { status, headers });
}

let fetchMock: jest.SpyInstance;
const realFetch = global.fetch;

beforeEach(() => {
  jest.clearAllMocks();
  process.env.CLOUDFLARE_BUCKET_URL = BUCKET;
  delete process.env.MEDIA_REFERENCE_DOMAINS;
  delete process.env.RESTRICT_UPLOAD_DOMAINS;
  fetchMock = jest
    .spyOn(global, 'fetch')
    .mockImplementation(async () =>
      headResponse(200, { 'content-type': 'image/png', 'content-length': '2048' })
    );
});

afterEach(() => {
  fetchMock.mockRestore();
});

describe('POST /public/v1/upload-by-reference', () => {
  let app: INestApplication;
  let db: ReturnType<typeof makeService>;
  let port: number;

  // la petición va por http y no por fetch, que está sustituido para el HEAD
  function post(body: unknown): Promise<{ status: number; json: any }> {
    return new Promise((resolve, reject) => {
      const payload = JSON.stringify(body);
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          path: '/public/v1/upload-by-reference',
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'content-length': Buffer.byteLength(payload),
          },
        },
        (res) => {
          let text = '';
          res.on('data', (c) => (text += c));
          res.on('end', () =>
            resolve({ status: res.statusCode!, json: text ? JSON.parse(text) : null })
          );
        }
      );
      req.on('error', reject);
      req.end(payload);
    });
  }

  beforeAll(async () => {
    db = makeService();
    const moduleRef = await Test.createTestingModule({
      controllers: [PublicMediaReferenceController],
      providers: [{ provide: MediaService, useValue: db.service }],
    }).compile();
    app = moduleRef.createNestApplication();
    // lo que deja PublicAuthMiddleware al validar la API key
    app.use((req: any, _res: any, next: () => void) => {
      req.org = { id: 'org-1' };
      next();
    });
    app.useGlobalPipes(new ValidationPipe({ transform: true }));
    await app.listen(0, '127.0.0.1');
    port = (app.getHttpServer().address() as AddressInfo).port;
  });

  beforeEach(() => {
    db.rows.length = 0;
  });

  afterAll(async () => {
    await app.close();
  });

  it('registra el original sin descargarlo ni subir una copia', async () => {
    const res = await post({ url: ORIGINAL, name: 'Placa 1' });

    expect(res.status).toBe(201);
    expect(res.json).toEqual({
      id: 'media-1',
      name: 'placa-01.png',
      originalName: 'Placa 1',
      path: ORIGINAL,
      thumbnail: null,
      alt: null,
      status: 'ready',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(ORIGINAL);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({
      method: 'HEAD',
      redirect: 'manual',
    });
    expect(db.media.create.mock.calls[0][0].data).toMatchObject({
      organization: { connect: { id: 'org-1' } },
      path: ORIGINAL,
      fileSize: 2048,
      status: 'ready',
      isReference: true,
    });
    expect(mockStorage.uploadStream).not.toHaveBeenCalled();
    expect(mockStorage.uploadSimple).not.toHaveBeenCalled();
    expect(mockStorage.uploadFile).not.toHaveBeenCalled();
    expect(mockProcessor.submit).not.toHaveBeenCalled();
  });

  it('sin name usa el nombre del archivo', async () => {
    const res = await post({ url: ORIGINAL });
    expect(res.status).toBe(201);
    expect(res.json.originalName).toBe('placa-01.png');
  });

  it('rechaza un dominio que no es el del bucket, sin pedir nada', async () => {
    const res = await post({ url: 'https://otro.example.com/moodboard/a.png' });

    expect(res.status).toBe(400);
    expect(res.json.msg).toMatch(/allowed media reference domain/);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(db.media.create).not.toHaveBeenCalled();
  });

  it('acepta los dominios de MEDIA_REFERENCE_DOMAINS en lugar del bucket', async () => {
    process.env.MEDIA_REFERENCE_DOMAINS =
      'media.example.com, https://cdn.example.com';

    expect(
      (await post({ url: 'https://cdn.example.com/a/b.png' })).status
    ).toBe(201);
    expect(
      (await post({ url: 'https://media.example.com/a/b.png' })).status
    ).toBe(201);
    expect((await post({ url: ORIGINAL })).status).toBe(400);
  });

  it('rechaza un objeto que no existe en el bucket', async () => {
    fetchMock.mockResolvedValueOnce(headResponse(404, {}));

    const res = await post({ url: ORIGINAL });
    expect(res.status).toBe(400);
    expect(res.json.msg).toMatch(/not found/i);
    expect(db.media.create).not.toHaveBeenCalled();
  });

  it('rechaza una redirección en lugar de seguirla', async () => {
    fetchMock.mockResolvedValueOnce(
      headResponse(302, { location: 'https://otro.example.com/a.png' })
    );

    expect((await post({ url: ORIGINAL })).status).toBe(400);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(db.media.create).not.toHaveBeenCalled();
  });

  it('rechaza un archivo servido con un tipo distinto al de su extensión', async () => {
    fetchMock.mockResolvedValueOnce(
      headResponse(200, {
        'content-type': 'application/octet-stream',
        'content-length': '10',
      })
    );

    const res = await post({ url: ORIGINAL });
    expect(res.status).toBe(400);
    expect(res.json.msg).toMatch(/application\/octet-stream/);
    expect(db.media.create).not.toHaveBeenCalled();
  });

  it('rechaza un archivo sin tamaño o más grande que el límite', async () => {
    fetchMock.mockResolvedValueOnce(
      headResponse(200, { 'content-type': 'image/png' })
    );
    expect((await post({ url: ORIGINAL })).status).toBe(400);

    fetchMock.mockResolvedValueOnce(
      headResponse(200, {
        'content-type': 'image/png',
        'content-length': String(11 * 1024 * 1024),
      })
    );
    const res = await post({ url: ORIGINAL });
    expect(res.status).toBe(400);
    expect(res.json.msg).toMatch(/too large/);
    expect(db.media.create).not.toHaveBeenCalled();
  });

  it('acepta un video mp4 con su tipo', async () => {
    fetchMock.mockResolvedValueOnce(
      headResponse(200, {
        'content-type': 'video/mp4',
        'content-length': String(200 * 1024 * 1024),
      })
    );
    const res = await post({ url: `${BUCKET}/moodboard/cliente-1/reel.mp4` });
    expect(res.status).toBe(201);
    expect(db.media.create.mock.calls[0][0].data.fileSize).toBe(
      200 * 1024 * 1024
    );
  });

  it('valida la extensión en el DTO, como upload-from-url', async () => {
    const res = await post({ url: `${BUCKET}/moodboard/cliente-1/video.mov` });
    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(db.media.create).not.toHaveBeenCalled();
  });
});

describe('el archivo de un medio por referencia no se toca', () => {
  const reference = (over: Row = {}): Row => ({
    id: 'ref-1',
    organizationId: 'org-1',
    name: 'placa-01.jpeg',
    originalName: 'placa-01.jpeg',
    path: `${BUCKET}/moodboard/cliente-1/placa-01.jpeg`,
    status: 'ready',
    isReference: true,
    deletedAt: null,
    ...over,
  });

  it('borrar el registro no llama a removeFile y solo marca deletedAt', async () => {
    const { service, media, rows } = makeService([reference()]);

    await service.deleteMedia('org-1', 'ref-1');

    expect(mockStorage.removeFile).not.toHaveBeenCalled();
    expect(media.delete).not.toHaveBeenCalled();
    expect(media.deleteMany).not.toHaveBeenCalled();
    expect(media.update).toHaveBeenCalledTimes(1);
    expect(Object.keys(media.update.mock.calls[0][0].data)).toEqual([
      'deletedAt',
    ]);
    expect(rows[0].path).toBe(reference().path);
  });

  it('el normalizador no lo recibe: se libera sin pedir URLs firmadas', async () => {
    const { service, rows } = makeService([reference({ status: 'processing' })]);

    expect(await service.submitProcessing('ref-1')).toBeNull();

    expect(mockProcessor.submit).not.toHaveBeenCalled();
    expect(mockStorage.signDownloadUrl).not.toHaveBeenCalled();
    expect(mockStorage.signUploadUrl).not.toHaveBeenCalled();
    expect(rows[0]).toMatchObject({
      status: 'ready',
      name: 'placa-01.jpeg',
      path: reference().path,
    });
  });

  it('un trabajo del normalizador no lo renombra ni borra el original', async () => {
    const { service, rows } = makeService([reference({ status: 'processing' })]);
    mockProcessor.status.mockResolvedValue({
      status: 'completed',
      result: { status: 'completed', output: { bytes: 10 } },
    });

    expect(await service.checkProcessing('ref-1', 'job-1')).toBe(true);

    expect(mockStorage.removeFile).not.toHaveBeenCalled();
    expect(rows[0]).toMatchObject({
      status: 'ready',
      name: 'placa-01.jpeg',
      path: reference().path,
    });
  });

  it('control: el mismo trabajo sobre un medio propio sí cambia y borra el original', async () => {
    const own = reference({
      id: 'own-1',
      isReference: false,
      status: 'processing',
      path: `${BUCKET}/placa-01.jpeg`,
    });
    const { service, rows } = makeService([own]);
    mockProcessor.status.mockResolvedValue({
      status: 'completed',
      result: { status: 'completed', output: { bytes: 10 } },
    });

    await service.checkProcessing('own-1', 'job-1');

    expect(mockStorage.removeFile).toHaveBeenCalledWith('placa-01.jpeg');
    expect(rows[0]).toMatchObject({ name: 'placa-01.jpg', path: `${BUCKET}/placa-01.jpg` });
  });
});

describe('validación de las URLs de medios', () => {
  it('lee los orígenes del bucket o de MEDIA_REFERENCE_DOMAINS', () => {
    expect(mediaReferenceOrigins()).toEqual([BUCKET]);

    process.env.MEDIA_REFERENCE_DOMAINS =
      'media.example.com, http://localhost:9000/bucket, , ::nada::';
    expect(mediaReferenceOrigins()).toEqual([
      'https://media.example.com',
      'http://localhost:9000',
    ]);
  });

  it('exige el origen exacto, una ruta y nada de credenciales', () => {
    expect(isMediaReferenceUrl(ORIGINAL)).toBe(true);
    expect(isMediaReferenceUrl(`${BUCKET}/`)).toBe(false);
    expect(isMediaReferenceUrl('http://pub-bucket.r2.dev/a.png')).toBe(false);
    expect(isMediaReferenceUrl('https://pub-bucket.r2.dev:8443/a.png')).toBe(false);
    expect(isMediaReferenceUrl('https://x@pub-bucket.r2.dev/a.png')).toBe(false);
    expect(isMediaReferenceUrl('https://pub-bucket.r2.dev.evil.com/a.png')).toBe(false);
    expect(isMediaReferenceUrl('no es url')).toBe(false);

    delete process.env.CLOUDFLARE_BUCKET_URL;
    expect(isMediaReferenceUrl(ORIGINAL)).toBe(false);
  });

  it('RESTRICT_UPLOAD_DOMAINS deja pasar las referencias y nada más', () => {
    process.env.RESTRICT_UPLOAD_DOMAINS = 'uploads.postiz.example';

    expect(isAllowedUploadPath('https://uploads.postiz.example/x.png')).toBe(true);
    expect(isAllowedUploadPath(ORIGINAL)).toBe(true);
    expect(isAllowedUploadPath('https://otro.example.com/x.png')).toBe(false);
  });

  it('MediaDto acepta la URL de una referencia al programar un post', async () => {
    process.env.RESTRICT_UPLOAD_DOMAINS = 'uploads.postiz.example';

    const ok = plainToInstance(MediaDto, { id: 'ref-1', path: ORIGINAL });
    expect(await validate(ok)).toEqual([]);

    const foreign = plainToInstance(MediaDto, {
      id: 'x',
      path: 'https://otro.example.com/x.png',
    });
    expect((await validate(foreign)).map((e) => e.property)).toEqual(['path']);
  });
});

afterAll(() => {
  global.fetch = realFetch;
});
