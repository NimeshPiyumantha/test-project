import { HttpException, NotFoundException } from '@nestjs/common';
import type { ArgumentsHost } from '@nestjs/common';

import { HttpExceptionFilter } from './exception.filter';
import { ApiException } from './api.exception';

function makeHost() {
  const res = {
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis(),
  };
  const host = {
    switchToHttp: () => ({
      getResponse: () => res,
      getRequest: () => ({ path: '/x', method: 'GET' }),
    }),
  } as unknown as ArgumentsHost;
  return { host, res };
}

const config = (env: string) => ({ get: () => env }) as never;

describe('HttpExceptionFilter', () => {
  it('renders ApiException as { success:false, message } and omits empty errors', () => {
    const { host, res } = makeHost();
    new HttpExceptionFilter(config('production')).catch(
      ApiException.notFound(),
      host,
    );
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      message: 'Resource not found',
    });
  });

  it('includes errors when the ApiException carries them', () => {
    const { host, res } = makeHost();
    new HttpExceptionFilter(config('production')).catch(
      ApiException.badRequest('Invalid', [{ field: 'x' }]),
      host,
    );
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      message: 'Invalid',
      errors: [{ field: 'x' }],
    });
  });

  it('maps a Multer error to the { success, code, message } shape', () => {
    const { host, res } = makeHost();
    const multer = { name: 'MulterError', code: 'LIMIT_FILE_SIZE' };
    new HttpExceptionFilter(config('production')).catch(multer, host);
    expect(res.status).toHaveBeenCalledWith(413);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      code: 'FILE_TOO_LARGE',
      message: 'File is too large. Please upload a smaller file.',
    });
  });

  it('rewrites a Nest 404 to the backend "Route not found" body', () => {
    const { host, res } = makeHost();
    new HttpExceptionFilter(config('production')).catch(
      new NotFoundException('Cannot GET /api/v1/nope'),
      host,
    );
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      message: 'Route not found',
    });
  });

  it('preserves an explicit HttpException message', () => {
    const { host, res } = makeHost();
    new HttpExceptionFilter(config('production')).catch(
      new HttpException('Nope', 403),
      host,
    );
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({ success: false, message: 'Nope' });
  });

  it('hides the message of an unknown error in production, shows it otherwise', () => {
    const prod = makeHost();
    new HttpExceptionFilter(config('production')).catch(
      new Error('secret detail'),
      prod.host,
    );
    expect(prod.res.status).toHaveBeenCalledWith(500);
    expect(prod.res.json).toHaveBeenCalledWith({
      success: false,
      message: 'Internal server error',
    });

    const dev = makeHost();
    new HttpExceptionFilter(config('development')).catch(
      new Error('secret detail'),
      dev.host,
    );
    expect(dev.res.json).toHaveBeenCalledWith({
      success: false,
      message: 'secret detail',
    });
  });
});
