import { type Me } from '@finops/contracts';
import { Controller, Get, Header } from '@nestjs/common';
import { CurrentPrincipal, type Principal, UserScoped } from '../../common/index.js';
import { IdentityService } from './identity.service.js';

@Controller('me')
export class MeController {
  constructor(private readonly identity: IdentityService) {}

  @Get()
  @UserScoped()
  @Header('Cache-Control', 'no-store')
  me(@CurrentPrincipal() principal: Principal): Promise<Me> {
    return this.identity.me(principal);
  }
}
