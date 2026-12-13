import {
  Body,
  Controller,
  Get,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards';
import { AdaptiveService } from './adaptive.service';

@UseGuards(JwtAuthGuard)
@Controller('adaptive')
export class AdaptiveController {
  constructor(private readonly adaptiveService: AdaptiveService) {}

  @Get('dashboard')
  getAdaptiveDashboard(
    @Req() req: any,
    @Query('subject') subject?: string,
  ): Promise<any> {
    return this.adaptiveService.getAdaptiveDashboard(req.user.id, subject);
  }

  @Get('chapter-profile')
  getChapterAdaptiveProfile(
    @Req() req: any,
    @Query('className') className: string,
    @Query('subject') subject: string,
    @Query('chapter') chapter: string,
  ): Promise<any> {
    return this.adaptiveService.getChapterAdaptiveProfile(
      req.user.id,
      className || 'Class 9',
      subject || 'Physics',
      chapter || '',
    );
  }

  @Post('quiz/generate')
  generateAdaptiveQuiz(@Req() req: any, @Body() body: any): Promise<any> {
    return this.adaptiveService.generateAdaptiveQuiz(req.user.id, body);
  }

  @Post('roadmap/refresh')
  refreshAiRoadmap(@Req() req: any, @Body() body: any): Promise<any> {
    return this.adaptiveService.refreshAiRoadmap(req.user.id, body);
  }
}