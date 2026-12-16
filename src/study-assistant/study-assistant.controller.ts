import {
    Body,
    Controller,
    Delete,
    Get,
    Param,
    Patch,
    Post,
    Query,
    Req,
    UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard, Roles, RolesGuard } from '../auth/guards';
import { TextbookSyncService } from './textbook-sync.service';
import {
    ExerciseSolveMode,
    StudyAssistantService,
} from './study-assistant.service';

@Controller('study-assistant')
export class StudyAssistantController {
    constructor(
        private readonly syncService: TextbookSyncService,
        private readonly assistantService: StudyAssistantService,
    ) { }

    private getUserId(req: any): string {
        return String(
            req?.user?.id ||
            req?.user?.userId ||
            req?.user?.sub ||
            req?.user?._id ||
            '',
        );
    }

    // ===== STUDENT ENDPOINTS =====
    @UseGuards(JwtAuthGuard)
    @Get('catalog')
    getCatalog(
        @Req() req: any,
        @Query('className') className?: string,
        @Query('boardId') boardId?: string,
    ) {
        return this.syncService.getUnifiedCatalog(this.getUserId(req), {
            className,
            boardId,
        });
    }

    @UseGuards(JwtAuthGuard)
    @Get('books/:bookId/chapters')
    getBookChapters(
        @Param('bookId') bookId: string,
        @Query('autoSync') autoSync?: string,
    ) {
        return this.syncService.getUnifiedBookChapters(bookId, {
            autoSyncIfMissing: autoSync !== 'false',
        });
    }

    @UseGuards(JwtAuthGuard)
    @Get('sessions')
    getSessions(@Req() req: any) {
        return this.assistantService.getSessions(this.getUserId(req));
    }

    @UseGuards(JwtAuthGuard)
    @Delete('sessions/:sessionId')
    deleteSession(@Req() req: any, @Param('sessionId') sessionId: string) {
        return this.assistantService.deleteSession(this.getUserId(req), sessionId);
    }

    @UseGuards(JwtAuthGuard)
    @Post('chat')
    askTutor(
        @Req() req: any,
        @Body()
        body: {
            sessionId?: string;
            sessionTitle?: string;
            bookId: string;
            chapterId: string;
            topic?: string;
            message: string;
            languagePreference?: 'AUTO' | 'ENGLISH' | 'SIMPLE_ENGLISH' | 'ROMAN_URDU';
        },
    ) {
        return this.assistantService.askTextbookTutor(this.getUserId(req), body);
    }

    @UseGuards(JwtAuthGuard)
    @Get('exercises')
    getChapterExercises(
        @Query('bookId') bookId: string,
        @Query('chapterId') chapterId: string,
        @Query('refresh') refresh?: string,
    ) {
        return this.assistantService.getChapterExercises(
            bookId,
            chapterId,
            refresh === 'true',
        );
    }

    @UseGuards(JwtAuthGuard)
    @Post('exercises/solve')
    solveExercise(
        @Req() req: any,
        @Body()
        body: {
            bookId: string;
            chapterId: string;
            mode: ExerciseSolveMode;
            exerciseId?: string;
            specificQuestionText?: string;
            languagePreference?: 'ENGLISH' | 'SIMPLE_ENGLISH' | 'ROMAN_URDU';
        },
    ) {
        return this.assistantService.solveChapterExercise(
            this.getUserId(req),
            body,
        );
    }

    @UseGuards(JwtAuthGuard)
    @Get('lectures/match')
    matchLectures(
        @Query('className') className?: string,
        @Query('subjectName') subjectName?: string,
        @Query('bookId') bookId?: string,
        @Query('chapterId') chapterId?: string,
        @Query('chapterNumber') chapterNumber?: string,
        @Query('chapterTitle') chapterTitle?: string,
        @Query('topic') topic?: string,
    ) {
        return this.syncService.findMatchedLectures({
            className,
            subjectName,
            bookId,
            chapterId,
            chapterNumber: chapterNumber ? Number(chapterNumber) : null,
            chapterTitle,
            topic,
        });
    }

    // ===== ADMIN ENDPOINTS =====
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles('ADMIN')
    @Post('admin/books/:bookId/sync')
    adminSyncBook(
        @Param('bookId') bookId: string,
        @Body() body?: { force?: boolean },
    ) {
        return this.syncService.syncBookFromUploadedPdf(bookId, {
            force: body?.force !== false,
        });
    }

    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles('ADMIN')
    @Post('admin/books/:bookId/chapters/:chapterId/index')
    adminIndexChapter(
        @Param('bookId') bookId: string,
        @Param('chapterId') chapterId: string,
        @Body() body?: { force?: boolean },
    ) {
        return this.syncService.syncChapterDeepIndex(
            bookId,
            chapterId,
            body?.force !== false,
        );
    }

    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles('ADMIN')
    @Patch('admin/chapters/:chapterId/mapping')
    adminUpdateChapterMapping(
        @Param('chapterId') chapterId: string,
        @Body() body: any,
    ) {
        return this.syncService.updateChapterMapping(chapterId, body);
    }

    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles('ADMIN')
    @Patch('admin/lectures/:playlistId/map')
    adminMapLecture(
        @Param('playlistId') playlistId: string,
        @Body() body: any,
    ) {
        return this.syncService.mapLectureToTextbook(playlistId, body);
    }
}