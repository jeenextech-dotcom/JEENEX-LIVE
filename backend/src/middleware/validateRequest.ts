import type {NextFunction, Request, Response} from 'express';
import type {ZodError, ZodType} from 'zod';
import {ValidationError} from '../utils/errors.js';

export interface RequestValidationSchemas {
  body?: ZodType;
  query?: ZodType;
  params?: ZodType;
}

function formatZodIssues(error: ZodError): Array<{path: string; message: string}> {
  return error.issues.map((issue) => ({
    path: issue.path.join('.') || 'root',
    message: issue.message,
  }));
}

export function validateRequest(schemas: RequestValidationSchemas) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    try {
      if (schemas.params) {
        const parsedParams = schemas.params.safeParse(req.params);
        if (!parsedParams.success) {
          throw new ValidationError('Invalid route parameters', formatZodIssues(parsedParams.error));
        }
        req.params = parsedParams.data as Request['params'];
      }

      if (schemas.query) {
        const parsedQuery = schemas.query.safeParse(req.query);
        if (!parsedQuery.success) {
          throw new ValidationError('Invalid query parameters', formatZodIssues(parsedQuery.error));
        }
        req.query = parsedQuery.data as Request['query'];
      }

      if (schemas.body) {
        const parsedBody = schemas.body.safeParse(req.body);
        if (!parsedBody.success) {
          throw new ValidationError('Invalid request body', formatZodIssues(parsedBody.error));
        }
        req.body = parsedBody.data;
      }

      next();
    } catch (error) {
      next(error);
    }
  };
}
