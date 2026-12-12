import { Controller, Get, UseGuards } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { JwtAuthGuard, Roles, RolesGuard } from '../auth/guards';
import {
  User,
  UserDocument,
  StudentProfile,
  StudentProfileDocument,
  LectureProgress,
  LectureProgressDocument,
  QuizAttempt,
  QuizAttemptDocument,
  PaperAnalysis,
  PaperAnalysisDocument,
  AiChatMessage,
  AiChatMessageDocument,
} from '../schemas/schemas';

@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN')
@Controller('admin/monitor')
export class AdminMonitorController {
  constructor(
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    @InjectModel(StudentProfile.name)
    private profileModel: Model<StudentProfileDocument>,
    @InjectModel(LectureProgress.name)
    private progressModel: Model<LectureProgressDocument>,
    @InjectModel(QuizAttempt.name) private quizModel: Model<QuizAttemptDocument>,
    @InjectModel(PaperAnalysis.name)
    private analysisModel: Model<PaperAnalysisDocument>,
    @InjectModel(AiChatMessage.name)
    private chatModel: Model<AiChatMessageDocument>,
  ) {}

  @Get()
  async getDailyMonitoring() {
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    const [
      totalStudents,
      todayRegistered,
      todayLecturesWatched,
      todayQuizzesAttempted,
      todayPapersAnalyzed,
      todayAiChats,
      students,
      profiles,
      allProgress,
      allQuizzes,
      allAnalyses,
    ] = await Promise.all([
      this.userModel.countDocuments({ role: 'STUDENT' }),
      this.userModel.countDocuments({
        role: 'STUDENT',
        createdAt: { $gte: startOfToday },
      }),
      this.progressModel.countDocuments({
        lastWatchedAt: { $gte: startOfToday },
      }),
      this.quizModel.countDocuments({ createdAt: { $gte: startOfToday } }),
      this.analysisModel.countDocuments({ createdAt: { $gte: startOfToday } }),
      this.chatModel.countDocuments({
        role: 'user',
        createdAt: { $gte: startOfToday },
      }),
      this.userModel
        .find({ role: 'STUDENT' })
        .select('-passwordHash')
        .sort({ createdAt: -1 })
        .lean(),
      this.profileModel.find().lean(),
      this.progressModel.find().lean(),
      this.quizModel.find().sort({ createdAt: -1 }).lean(),
      this.analysisModel.find().lean(),
    ]);

    const profileMap = new Map(profiles.map((p: any) => [p.userId.toString(), p]));

    const activeTodaySet = new Set<string>();
    allProgress.forEach((p: any) => {
      if (new Date(p.lastWatchedAt) >= startOfToday) {
        activeTodaySet.add(p.userId.toString());
      }
    });
    allQuizzes.forEach((q: any) => {
      if (new Date(q.createdAt) >= startOfToday) {
        activeTodaySet.add(q.userId.toString());
      }
    });

    const studentRows = students.map((st: any) => {
      const id = st._id.toString();
      const prof = profileMap.get(id);
      const stLectures = allProgress.filter(
        (p: any) => p.userId.toString() === id && (p.completed || p.progressPercent > 0),
      );
      const stQuizzes = allQuizzes.filter((q: any) => q.userId.toString() === id);
      const stAnalyses = allAnalyses.filter(
        (a: any) => a.userId.toString() === id,
      );
      const avgScore =
        stQuizzes.length > 0
          ? Math.round(
              stQuizzes.reduce((s, q: any) => s + (q.percentage || 0), 0) /
                stQuizzes.length,
            )
          : 0;

      return {
        id,
        fullName: st.fullName,
        email: st.email,
        isActive: st.isActive,
        className: prof?.className || 'Class 9',
        boardName: prof?.boardName || 'FBISE',
        lecturesWatched: stLectures.length,
        quizzesTaken: stQuizzes.length,
        avgQuizScore: avgScore,
        papersAnalyzed: stAnalyses.length,
        studiedToday: activeTodaySet.has(id),
        joinedAt: st.createdAt,
      };
    });

    return {
      todayStats: {
        totalStudents,
        todayRegistered,
        activeStudentsToday: activeTodaySet.size,
        todayLecturesWatched,
        todayQuizzesAttempted,
        todayPapersAnalyzed,
        todayAiChats,
      },
      studentRows,
      recentQuizzes: allQuizzes.slice(0, 8),
    };
  }
}