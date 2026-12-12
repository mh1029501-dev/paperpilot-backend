import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Query,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { JwtAuthGuard } from '../auth/guards';
import { FeaturesService } from './features.service';

@UseGuards(JwtAuthGuard)
@Controller()
export class FeaturesController {
  constructor(private readonly featuresService: FeaturesService) {}

  // AI Study Assistant
  @Get('assistant/sessions')
  getChatSessions(@Req() req: any) {
    return this.featuresService.getChatSessions(req.user.id);
  }

  @Post('assistant/chat')
  sendChat(@Req() req: any, @Body() body: any) {
    return this.featuresService.sendChatMessage(req.user.id, body);
  }

  @Delete('assistant/sessions/:sessionId')
  deleteSession(@Req() req: any, @Param('sessionId') sessionId: string) {
    return this.featuresService.deleteChatSession(req.user.id, sessionId);
  }

  // AI Quiz Generator
  @Post('quiz/generate')
  generateQuiz(@Body() body: any) {
    return this.featuresService.generateQuiz(body);
  }

  @Post('quiz/submit')
  submitQuiz(@Req() req: any, @Body() body: any) {
    return this.featuresService.submitQuiz(req.user.id, body);
  }

  @Get('quiz/history')
  getQuizHistory(@Req() req: any) {
    return this.featuresService.getQuizHistory(req.user.id);
  }

  // Past Paper Library & 3-Year AI Combined Analysis
  @Get('past-papers')
  getPastPapers(
    @Query('className') className?: string,
    @Query('subject') subject?: string,
    @Query('year') year?: string,
    @Query('examType') examType?: string,
  ) {
    return this.featuresService.getPublicPastPapers({
      className,
      subject,
      year,
      examType,
    });
  }

  @Get('past-papers/combined-analysis')
  getCombinedPastPaperAnalysis(
    @Query('className') className?: string,
    @Query('subject') subject?: string,
  ) {
    return this.featuresService.getCombinedPastPaperAnalysis(
      className || 'Class 9',
      subject || 'Physics',
    );
  }

  @Post('past-papers/analyze')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: 10 * 1024 * 1024 },
    }),
  )
  analyzePastPaper(
    @UploadedFile() file: any,
    @Body() body: any,
    @Req() req: any,
  ) {
    return this.featuresService.analyzePastPaper(req.user.id, file, body);
  }

  @Get('past-papers/my-analyses')
  getMyAnalyses(@Req() req: any) {
    return this.featuresService.getMyAnalyses(req.user.id);
  }

  // Published AI Generated Papers for Students
  @Get('generated-papers')
  getPublishedGeneratedPapers(@Query('className') className?: string) {
    return this.featuresService.getPublishedGeneratedPapers(className);
  }

  // Case-Based & Personalized AI Question Paper Generator
  @Get('papers/categories')
  getPaperCategories() {
    return this.featuresService.getPaperCategories();
  }

  @Post('papers/generate-case')
  generateCasePaper(@Req() req: any, @Body() body: any) {
    return this.featuresService.generateCasePaper(req.user.id, body);
  }

  @Post('papers/personalized/generate')
  generatePersonalizedPaper(@Req() req: any, @Body() body: any) {
    return this.featuresService.generatePersonalizedPaper(req.user.id, body);
  }

  @Get('papers/personalized')
  getMyPersonalizedPapers(@Req() req: any) {
    return this.featuresService.getMyPersonalizedPapers(req.user.id);
  }

  @Post('papers/personalized/:id/submit')
  submitPaperAttempt(
    @Req() req: any,
    @Param('id') id: string,
    @Body() body: any,
  ) {
    return this.featuresService.submitPaperAttempt(req.user.id, id, body);
  }

  // Weakness Detection
  @Get('weakness')
  getWeakness(@Req() req: any) {
    return this.featuresService.getWeaknessReport(req.user.id);
  }

  @Post('weakness/recalculate')
  recalculateWeakness(@Req() req: any) {
    return this.featuresService.recalculateWeakness(req.user.id);
  }
}