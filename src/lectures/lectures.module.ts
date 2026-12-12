import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { LecturesController } from './lectures.controller';
import { LecturesService } from './lectures.service';

@Module({
  imports: [AuthModule],
  controllers: [LecturesController],
  providers: [LecturesService],
})
export class LecturesModule {}