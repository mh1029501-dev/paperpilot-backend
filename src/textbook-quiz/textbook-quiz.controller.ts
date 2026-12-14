import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { JwtAuthGuard, Roles, RolesGuard } from '../auth/guards';
import { TextbookQuizService } from './textbook-quiz.service';

@Controller('textbook-quiz')
export class TextbookQuizController {
  constructor(private readonly service: TextbookQuizService) {}

  // ===== ADMIN ENDPOINTS =====
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Get('admin/books/:bookId/status')
  getAdminBookStatus(@Param('bookId') bookId: string) {
    return this.service.getAdminBookProcessingStatus(bookId);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Post('admin/books/:bookId/process-structure')
  processBookStructure(@Param('bookId') bookId: string) {
    return this.service.processBookStructure(bookId);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Post('admin/books/:bookId/process-chapter/:chapterId')
  processChapter(
    @Param('bookId') bookId: string,
    @Param('chapterId') chapterId: string,
  ) {
    return this.service.processChapterTopicsAndEmbeddings(bookId, chapterId);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Patch('admin/chapters/:chapterId/pages')
  updateChapterPages(
    @Param('chapterId') chapterId: string,
    @Body() body: any,
  ) {
    return this.service.updateChapterPageRange(chapterId, body);
  }

  // ===== STUDENT ENDPOINTS =====
  @UseGuards(JwtAuthGuard)
  @Get('catalog')
  getCatalog(@Req() req: any) {
    return this.service.getStudentCatalog(req.user.id);
  }

  @UseGuards(JwtAuthGuard)
  @Get('books/:bookId/chapters')
  getBookChapters(@Param('bookId') bookId: string) {
    return this.service.getBookChaptersForStudent(bookId);
  }

  @UseGuards(JwtAuthGuard)
  @Get('books/:bookId/chapters/:chapterId')
  getChapterDetail(
    @Req() req: any,
    @Param('bookId') bookId: string,
    @Param('chapterId') chapterId: string,
  ) {
    return this.service.getChapterDetailsForStudent(
      req.user.id,
      bookId,
      chapterId,
    );
  }

  // Authenticated PDF metadata endpoint for Next.js edge streaming proxy
  @UseGuards(JwtAuthGuard)
  @Get('books/:bookId/pdf-source')
  getPdfSource(@Param('bookId') bookId: string) {
    return this.service.getBookPdfUrl(bookId);
  }

  // Direct authenticated PDF proxy (used on localhost / PDFs <= 4MB)
  @UseGuards(JwtAuthGuard)
  @Get('books/:bookId/pdf')
  async streamBookPdf(
    @Param('bookId') bookId: string,
    @Res() res: Response,
  ) {
    const { pdfUrl, title } = await this.service.getBookPdfUrl(bookId);
    const upstream = await fetch(pdfUrl);
    if (!upstream.ok) {
      res.status(upstream.status).json({ message: 'Failed to load textbook PDF.' });
      return;
    }

    const buf = Buffer.from(await upstream.arrayBuffer());
    const safeName = title.replace(/[^a-zA-Z0-9._-]/g, '_');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${safeName}.pdf"`);
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.send(buf);
  }

  @UseGuards(JwtAuthGuard)
  @Post('generate')
  generateQuiz(@Req() req: any, @Body() body: any) {
    return this.service.generateTextbookQuiz(req.user.id, body);
  }

  @UseGuards(JwtAuthGuard)
  @Post('submit')
  submitQuiz(@Req() req: any, @Body() body: any) {
    return this.service.submitTextbookQuiz(req.user.id, body);
  }

  @UseGuards(JwtAuthGuard)
  @Get('history')
  getHistory(@Req() req: any) {
    return this.service.getStudentHistory(req.user.id);
  }
}