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
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { JwtAuthGuard, Roles, RolesGuard } from '../auth/guards';
import { AdminService } from './admin.service';

@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN')
@Controller('admin')
export class AdminController {
  constructor(private readonly adminService: AdminService) {}

  @Get('overview')
  getOverview() {
    return this.adminService.getOverview();
  }

  @Get('academics')
  getAcademics() {
    return this.adminService.getAcademics();
  }

  @Post('books/upload-extract')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: 10 * 1024 * 1024 },
    }),
  )
  uploadAndExtractBook(
    @UploadedFile() file: any,
    @Body() body: any,
    @Req() req: any,
  ) {
    return this.adminService.uploadAndExtractBook(req.user.id, file, body);
  }

  @Put('books/:subjectId/playlist')
  applyPlaylistToBook(
    @Param('subjectId') subjectId: string,
    @Body() body: { playlistUrl: string },
  ) {
    return this.adminService.applyPlaylistToBook(subjectId, body.playlistUrl);
  }

  @Post('classes')
  addClass(@Body() body: any) {
    return this.adminService.addClass(body);
  }

  @Delete('classes/:id')
  deleteClass(@Param('id') id: string) {
    return this.adminService.deleteClass(id);
  }

  @Post('lectures')
  @UseInterceptors(
    FileInterceptor('thumbnail', {
      storage: memoryStorage(),
      limits: { fileSize: 5 * 1024 * 1024 },
    }),
  )
  saveLecture(
    @UploadedFile() thumbnail: any,
    @Body() body: any,
    @Req() req: any,
  ) {
    return this.adminService.saveLecture(req.user.id, body, thumbnail);
  }

  @Delete('lectures/:id')
  deleteLecture(@Param('id') id: string) {
    return this.adminService.deleteLecture(id);
  }

  @Get('past-papers')
  getPastPapers() {
    return this.adminService.getPastPapers();
  }

  @Post('past-papers')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: 10 * 1024 * 1024 },
    }),
  )
  uploadPastPaper(
    @UploadedFile() file: any,
    @Body() body: any,
    @Req() req: any,
  ) {
    return this.adminService.uploadPastPaper(req.user.id, file, body);
  }

  @Delete('past-papers/:id')
  deletePastPaper(@Param('id') id: string) {
    return this.adminService.deletePastPaper(id);
  }

  // AI Paper Generation Routes
  @Post('papers/generate')
  generatePaper(@Body() body: any) {
    return this.adminService.generateExamPaperWithAi(body);
  }

  @Post('papers/publish')
  publishPaper(@Body() body: any) {
    return this.adminService.publishGeneratedPaper(body);
  }

  @Get('papers/generated')
  getGeneratedPapers() {
    return this.adminService.getGeneratedPapersAdmin();
  }

  @Patch('papers/:id/toggle')
  toggleGeneratedPaper(@Param('id') id: string) {
    return this.adminService.toggleGeneratedPaper(id);
  }

  @Delete('papers/:id')
  deleteGeneratedPaper(@Param('id') id: string) {
    return this.adminService.deleteGeneratedPaper(id);
  }

  @Get('students')
  getStudents(@Query('search') search?: string) {
    return this.adminService.getStudents(search);
  }

  @Patch('students/:id/toggle-status')
  toggleStudentStatus(@Param('id') id: string) {
    return this.adminService.toggleStudentStatus(id);
  }
}