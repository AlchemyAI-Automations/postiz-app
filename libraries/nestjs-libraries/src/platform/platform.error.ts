import { HttpException } from '@nestjs/common';

// `code` is only there when the caller can do something about it
export const platformError = (status: number, msg: string, code?: string) =>
  new HttpException({ msg, ...(code ? { code } : {}) }, status);
