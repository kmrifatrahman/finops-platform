import { type Liveness, type Readiness } from '@finops/contracts';
import { Controller, Get, Header, HttpStatus, Res } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from '../../common/index.js';
import { type FastifyReply } from 'fastify';
import { HealthService } from './health.service.js';

@Controller('health')
@Public()
export class HealthController {
  constructor(private readonly health: HealthService) {}

  /** Process is up. Cheap and never touches dependencies, so it is not rate limited. */
  @Get('live')
  @SkipThrottle()
  @Header('Cache-Control', 'no-store')
  live(): Liveness {
    return this.health.liveness();
  }

  /** All dependencies reachable: 200 when ready, 503 otherwise. Rate limited (it does I/O). */
  @Get('ready')
  @Header('Cache-Control', 'no-store')
  async ready(@Res({ passthrough: true }) reply: FastifyReply): Promise<Readiness> {
    const readiness = await this.health.readiness();
    if (readiness.status !== 'ready') reply.status(HttpStatus.SERVICE_UNAVAILABLE);
    return readiness;
  }
}
