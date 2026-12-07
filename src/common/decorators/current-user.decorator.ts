import { createParamDecorator, ExecutionContext } from '@nestjs/common';

export interface AuthUser {
  sub: string;
  id: string;
  sid?: string;
  email: string;
  primaryRole: string;
  global_permissions: string[];
  tenant_permissions: Record<string, string[]>;
  iat?: number;
}

export const CurrentUser = createParamDecorator(
  (data: unknown, ctx: ExecutionContext): AuthUser => {
    const request = ctx.switchToHttp().getRequest();
    return request.user;
  },
);
