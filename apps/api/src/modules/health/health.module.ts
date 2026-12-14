import { Controller, Get, Module, ServiceUnavailableException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { Public } from '../../common/request-context';

@Controller('health')
class HealthController {
  constructor(private readonly db: DbService) {}
  @Public() @Get()
  async health() {
    try {
      await this.db.query('SELECT 1');
      return { status: 'ok', db: 'up', time: new Date().toISOString() };
    } catch {
      throw new ServiceUnavailableException({ code: 'DB_DOWN', message: 'Database tidak tersedia' });
    }
  }
}
@Module({ controllers: [HealthController] })
export class HealthModule {}
