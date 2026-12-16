import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards';
import {
  AssessmentCoverageType,
  GeneralAssessmentService,
} from './general-assessment.service';

@Controller('textbook-quiz')
@UseGuards(JwtAuthGuard)
export class GeneralAssessmentController {
  constructor(private readonly assessmentService: GeneralAssessmentService) {}

  private getUserId(req: any): string {
    return String(
      req?.user?.userId || req?.user?.sub || req?.user?._id || req?.user?.id || '',
    );
  }

  @Get('assessment/catalog')
  async getUploadedCatalog() {
    return this.assessmentService.getUploadedTextbookCatalog();
  }

  @Get('assessment/chapters')
  async getBookChaptersWithTopics(@Query('bookId') bookId: string) {
    return this.assessmentService.getChaptersWithTopics(bookId);
  }

  @Get('assessment/status')
  async getAssessmentStatus(
    @Req() req: any,
    @Query('bookId') bookId: string,
    @Query('chapterId') chapterId: string,
  ) {
    return this.assessmentService.getAssessmentStatus(
      this.getUserId(req),
      bookId,
      chapterId,
    );
  }

  @Post('assessment/save-prompt')
  async saveCustomPrompt(
    @Req() req: any,
    @Body()
    body: {
      bookId: string;
      chapterId: string;
      customPrompt?: string;
      selectedTopics?: string[];
    },
  ) {
    return this.assessmentService.saveCustomPrompt(this.getUserId(req), body);
  }

  @Post('assessment/generate')
  async generateGeneralAssessment(
    @Req() req: any,
    @Body()
    body: {
      bookId: string;
      chapterId: string;
      coverageType: AssessmentCoverageType;
      selectedTopics?: string[];
      savedCustomPrompt?: string;
      savedSelectedTopics?: string[];
    },
  ) {
    return this.assessmentService.generateGeneralAssessment(
      this.getUserId(req),
      body,
    );
  }

  @Post('assessment/submit')
  async submitGeneralAssessment(
    @Req() req: any,
    @Body()
    body: {
      assessmentId: string;
      answers: Record<string, any>;
      timeTakenSeconds?: number;
    },
  ) {
    return this.assessmentService.submitGeneralAssessment(
      this.getUserId(req),
      body,
    );
  }

  @Get('assessment/:assessmentId')
  async getAssessmentById(
    @Req() req: any,
    @Param('assessmentId') assessmentId: string,
  ) {
    return this.assessmentService.getAssessmentById(
      this.getUserId(req),
      assessmentId,
    );
  }

  @Post('personalized/generate')
  async generatePersonalizedQuiz(
    @Req() req: any,
    @Body()
    body: {
      bookId: string;
      chapterId: string;
      selectedTopics?: string[];
      customPrompt?: string;
      questionCount?: number;
    },
  ) {
    return this.assessmentService.generatePersonalizedQuiz(
      this.getUserId(req),
      body,
    );
  }

  @Post('personalized/submit')
  async submitPersonalizedQuiz(
    @Req() req: any,
    @Body()
    body: {
      assessmentId: string;
      quizSessionId?: string;
      answers: Record<string, any>;
      timeTakenSeconds?: number;
    },
  ) {
    return this.assessmentService.submitPersonalizedQuiz(
      this.getUserId(req),
      body,
    );
  }
}