import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module';
import { StudyAssistantModule } from '../study-assistant/study-assistant.module';
import { BooksController } from './books.controller';
import { BooksService } from './books.service';

@Module({
  imports: [AiModule, StudyAssistantModule],
  controllers: [BooksController],
  providers: [BooksService],
  exports: [BooksService],
})
export class BooksModule { }