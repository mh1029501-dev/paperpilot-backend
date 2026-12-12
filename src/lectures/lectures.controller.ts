import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Param,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtAuthGuard, Roles, RolesGuard } from '../auth/guards';
import { LecturesService } from './lectures.service';

@Controller('lectures')
export class LecturesController {
  constructor(
    private readonly lecturesService: LecturesService,
    private readonly config: ConfigService,
  ) {}

  @Post('seed-curriculum')
  seedCurriculum(@Body() body: { secret?: string }) {
    if (!body?.secret || body.secret !== this.config.get<string>('JWT_SECRET')) {
      throw new ForbiddenException('Invalid setup secret.');
    }
    return this.lecturesService.seedFullCurriculum();
  }

  @UseGuards(JwtAuthGuard)
  @Get('curriculum')
  getCurriculum(@Req() req: any, @Query('className') className?: string) {
    return this.lecturesService.getStudentCurriculum(req.user.id, className);
  }

  @UseGuards(JwtAuthGuard)
  @Post('ai-important-topics')
  identifyImportantTopics(@Body() body: any) {
    return this.lecturesService.identifyImportantChapterTopics(body);
  }

  @UseGuards(JwtAuthGuard)
  @Post(':id/progress')
  updateProgress(
    @Req() req: any,
    @Param('id') id: string,
    @Body() body: { progressPercent?: number; completed?: boolean },
  ) {
    return this.lecturesService.updateProgress(req.user.id, id, body);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Put(':id/links')
  updateLinks(@Param('id') id: string, @Body() body: any) {
    return this.lecturesService.updateLectureLinks(id, body);
  }
}