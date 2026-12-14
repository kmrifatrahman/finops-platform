import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { type AppRequest, PUBLIC_KEY } from '../../common/index.js';
import { errorMessage } from '../../error-message.js';
import { IdentityService } from './identity.service.js';

/** Global guard: every route needs a valid bearer access token unless it is @Public(). */
@Injectable()
export class AuthGuard implements CanActivate {
  private readonly logger = new Logger(AuthGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly identity: IdentityService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (
      this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, [
        context.getHandler(),
        context.getClass(),
      ])
    ) {
      return true;
    }
    const req = context.switchToHttp().getRequest<AppRequest>();
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw new UnauthorizedException('Missing bearer token');
    try {
      req.principal = await this.identity.authenticate(header.slice('Bearer '.length).trim());
    } catch (error) {
      this.logger.debug(`Rejected access token: ${errorMessage(error)}`);
      throw new UnauthorizedException('Invalid or expired token');
    }
    return true;
  }
}
