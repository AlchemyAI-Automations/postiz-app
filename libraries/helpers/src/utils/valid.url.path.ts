import {
  ValidationArguments,
  ValidatorConstraintInterface,
  ValidatorConstraint,
} from 'class-validator';

@ValidatorConstraint({ name: 'checkValidExtension', async: false })
export class ValidUrlExtension implements ValidatorConstraintInterface {
  validate(text: string, args: ValidationArguments) {
    return (
      !!text?.split?.('?')?.[0].endsWith('.png') ||
      !!text?.split?.('?')?.[0].endsWith('.jpg') ||
      !!text?.split?.('?')?.[0].endsWith('.jpeg') ||
      !!text?.split?.('?')?.[0].endsWith('.gif') ||
      !!text?.split?.('?')?.[0].endsWith('.webp') ||
      !!text?.split?.('?')?.[0].endsWith('.mp4')
    );
  }

  defaultMessage(args: ValidationArguments) {
    // here you can provide default error message if validation failed
    return (
      'File must have a valid extension: .png, .jpg, .jpeg, .gif, .webp, or .mp4'
    );
  }
}

// AlchemyAI: origins whose files can be registered as media by reference
// (POST /public/v1/upload-by-reference) instead of being copied. A comma
// separated MEDIA_REFERENCE_DOMAINS (origins or bare hosts, https assumed),
// or else the origin of CLOUDFLARE_BUCKET_URL
export const mediaReferenceOrigins = (): string[] =>
  (process.env.MEDIA_REFERENCE_DOMAINS || process.env.CLOUDFLARE_BUCKET_URL || '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      try {
        return new URL(entry.includes('://') ? entry : `https://${entry}`)
          .origin;
      } catch (err) {
        return '';
      }
    })
    .filter((origin) => origin && origin !== 'null');

export const isMediaReferenceUrl = (text: string) => {
  try {
    const url = new URL(text);
    return (
      !url.username &&
      !url.password &&
      url.pathname.length > 1 &&
      mediaReferenceOrigins().includes(url.origin)
    );
  } catch (err) {
    return false;
  }
};

// also used for media urls that don't come through a DTO, like pictures in a post body
export const isAllowedUploadPath = (text: string) => {
  if (!process.env.RESTRICT_UPLOAD_DOMAINS) {
    return true;
  }

  return (
    (text || 'invalid url').indexOf(process.env.RESTRICT_UPLOAD_DOMAINS) > -1 ||
    // AlchemyAI: media registered by reference keeps the URL of its bucket
    isMediaReferenceUrl(text)
  );
};

@ValidatorConstraint({ name: 'checkValidPath', async: false })
export class ValidUrlPath implements ValidatorConstraintInterface {
  validate(text: string, args: ValidationArguments) {
    return isAllowedUploadPath(text);
  }

  defaultMessage(args: ValidationArguments) {
    // here you can provide default error message if validation failed
    return (
      'URL must contain the domain: ' + process.env.RESTRICT_UPLOAD_DOMAINS + ' Make sure you first use the upload API route.'
    );
  }
}
