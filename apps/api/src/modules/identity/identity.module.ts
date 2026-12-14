import { Module } from '@nestjs/common';
import { AuthGuard } from './auth.guard.js';
import { IdentityService } from './identity.service.js';
import { MeController } from './me.controller.js';

@Module({
  controllers: [MeController],
  providers: [IdentityService, AuthGuard],
  exports: [IdentityService, AuthGuard],
})
export class IdentityModule {}
