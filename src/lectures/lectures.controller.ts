import {
  Body,
  Controller,
  Delete,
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
  @Get('by-chapter/:chapterId')
  getLecturesByChapter(@Param('chapterId') chapterId: string) {
    return this.lecturesService.getLecturesByChapter(chapterId);
  }

  // ===== ADMIN RECORDED LECTURES CRUD =====
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Get('admin')
  getAdminLectures(
    @Query('classId') classId?: string,
    @Query('subjectId') subjectId?: string,
    @Query('chapterId') chapterId?: string,
  ) {
    return this.lecturesService.getAdminLectures({
      classId,
      subjectId,
      chapterId,
    });
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Post('admin')
  createAdminLecture(@Body() body: any) {
    return this.lecturesService.createAdminLecture(body);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Put('admin/:id')
  updateAdminLecture(@Param('id') id: string, @Body() body: any) {
    return this.lecturesService.updateAdminLecture(id, body);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Delete('admin/:id')
  deleteAdminLecture(@Param('id') id: string) {
    return this.lecturesService.deleteAdminLecture(id);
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