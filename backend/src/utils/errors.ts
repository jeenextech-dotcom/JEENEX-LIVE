export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: unknown;
  public readonly expose: boolean;

  constructor(
    message: string,
    options: {
      statusCode?: number;
      code?: string;
      details?: unknown;
      expose?: boolean;
    } = {}
  ) {
    super(message);
    this.name = 'AppError';
    this.statusCode = options.statusCode ?? 500;
    this.code = options.code ?? 'INTERNAL_ERROR';
    this.details = options.details;
    this.expose = options.expose ?? this.statusCode < 500;
  }
}

export class ValidationError extends AppError {
  constructor(message: string, details?: unknown) {
    super(message, {
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      details,
      expose: true,
    });
    this.name = 'ValidationError';
  }
}

export class NotFoundError extends AppError {
  constructor(message = 'Requested resource was not found') {
    super(message, {
      statusCode: 404,
      code: 'NOT_FOUND',
      expose: true,
    });
    this.name = 'NotFoundError';
  }
}

export class CorsForbiddenError extends AppError {
  constructor(origin: string) {
    super(`Origin not allowed by CORS policy: ${origin}`, {
      statusCode: 403,
      code: 'CORS_FORBIDDEN',
      expose: true,
    });
    this.name = 'CorsForbiddenError';
  }
}
