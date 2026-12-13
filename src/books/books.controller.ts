import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard, Roles, RolesGuard } from '../auth/guards';
import { BooksService } from './books.service';

@Controller('books')
export class BooksController {
  constructor(private readonly booksService: BooksService) {}

  // Classes -> Subjects -> Chapters metadata
  @UseGuards(JwtAuthGuard)
  @Get('meta')
  getMeta(): Promise<any> {
    return this.booksService.getMeta();
  }

  // ===== ADMIN ENDPOINTS =====
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Get('admin')
  getAdminBooks(
    @Query('classId') classId?: string,
    @Query('subjectId') subjectId?: string,
    @Query('bookType') bookType?: string,
    @Query('semester') semester?: string,
    @Query('academicYear') academicYear?: string,
  ): Promise<any> {
    return this.booksService.getAdminBooks({
      classId,
      subjectId,
      bookType,
      semester,
      academicYear,
    });
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Post('admin')
  createBook(@Req() req: any, @Body() body: any): Promise<any> {
    return this.booksService.createBook(req.user.id, body);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Put('admin/:id')
  updateBook(@Param('id') id: string, @Body() body: any): Promise<any> {
    return this.booksService.updateBook(id, body);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Delete('admin/:id')
  deleteBook(@Param('id') id: string): Promise<any> {
    return this.booksService.deleteBook(id);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Post('admin/:id/extract-chapters')
  extractChapters(@Param('id') id: string): Promise<any> {
    return this.booksService.extractChaptersFromBook(id);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Get('admin/:id/chapters')
  getAdminBookChapters(@Param('id') id: string): Promise<any> {
    return this.booksService.getAdminBookChapters(id);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Post('admin/:id/chapters')
  addManualChapter(@Param('id') id: string, @Body() body: any): Promise<any> {
    return this.booksService.addManualChapter(id, body);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Patch('admin/:bookId/chapters/reorder')
  reorderChapters(
    @Param('bookId') bookId: string,
    @Body() body: { orderedChapterIds?: string[] },
  ): Promise<any> {
    return this.booksService.reorderChapters(
      bookId,
      body?.orderedChapterIds || [],
    );
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Put('admin/:bookId/chapters/:chapterId')
  updateChapter(
    @Param('bookId') bookId: string,
    @Param('chapterId') chapterId: string,
    @Body() body: any,
  ): Promise<any> {
    return this.booksService.updateChapter(bookId, chapterId, body);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Delete('admin/:bookId/chapters/:chapterId')
  deleteChapter(
    @Param('bookId') bookId: string,
    @Param('chapterId') chapterId: string,
  ): Promise<any> {
    return this.booksService.deleteChapter(bookId, chapterId);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Post('admin/:bookId/chapters/:chapterId/analyze')
  analyzeChapter(
    @Param('bookId') bookId: string,
    @Param('chapterId') chapterId: string,
    @Body() body: { force?: boolean },
  ): Promise<any> {
    return this.booksService.analyzeChapter(
      bookId,
      chapterId,
      Boolean(body?.force),
    );
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Patch('admin/:bookId/chapters/:chapterId/analysis')
  updateChapterAnalysis(
    @Req() req: any,
    @Param('bookId') bookId: string,
    @Param('chapterId') chapterId: string,
    @Body() body: any,
  ): Promise<any> {
    return this.booksService.updateChapterAnalysis(
      req.user.id,
      bookId,
      chapterId,
      body,
    );
  }

  // ===== STUDENT ENDPOINTS =====
  @UseGuards(JwtAuthGuard)
  @Get('student')
  getStudentBooks(
    @Req() req: any,
    @Query('classId') classId?: string,
    @Query('subjectId') subjectId?: string,
  ): Promise<any> {
    return this.booksService.getStudentBooks(req.user.id, {
      classId,
      subjectId,
    });
  }

  @UseGuards(JwtAuthGuard)
  @Get('student/:bookId')
  getStudentBookDetail(@Param('bookId') bookId: string): Promise<any> {
    return this.booksService.getStudentBookDetail(bookId);
  }

  @UseGuards(JwtAuthGuard)
  @Get('student/:bookId/chapters/:chapterId')
  getStudentChapterLearning(
    @Param('bookId') bookId: string,
    @Param('chapterId') chapterId: string,
  ): Promise<any> {
    return this.booksService.getStudentChapterLearning(bookId, chapterId);
  }
}