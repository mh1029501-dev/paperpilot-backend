import { Global, Module } from '@nestjs/common';
import { GeminiService } from './gemini.service';
import { SyllabusPaperService } from './syllabus-paper.service';

@Global()
@Module({
  providers: [GeminiService, SyllabusPaperService],
  exports: [GeminiService, SyllabusPaperService],
})
export class AiModule {}