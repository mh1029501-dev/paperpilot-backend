import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { JwtAuthGuard } from '../auth/guards';
import {
  StudentProfile,
  StudentProfileDocument,
  RecordedLecture,
  RecordedLectureDocument,
  LectureProgress,
  LectureProgressDocument,
  QuizAttempt,
  QuizAttemptDocument,
  PaperAnalysis,
  PaperAnalysisDocument,
  WeaknessReport,
  WeaknessReportDocument,
  GeneratedPaper,
  GeneratedPaperDocument,
} from '../schemas/schemas';

@UseGuards(JwtAuthGuard)
@Controller('dashboard')
export class DashboardController {
  constructor(
    @InjectModel(StudentProfile.name)
    private profileModel: Model<StudentProfileDocument>,
    @InjectModel(RecordedLecture.name)
    private lectureModel: Model<RecordedLectureDocument>,
    @InjectModel(LectureProgress.name)
    private progressModel: Model<LectureProgressDocument>,
    @InjectModel(QuizAttempt.name)
    private quizModel: Model<QuizAttemptDocument>,
    @InjectModel(PaperAnalysis.name)
    private analysisModel: Model<PaperAnalysisDocument>,
    @InjectModel(WeaknessReport.name)
    private weaknessModel: Model<WeaknessReportDocument>,
    @InjectModel(GeneratedPaper.name)
    private genPaperModel: Model<GeneratedPaperDocument>,
  ) {}

  @Get()
  async getDashboard(@Req() req: any) {
    const userId = req.user.id;

    const [
      profile,
      lectureProgress,
      totalPublishedLectures,
      quizAttempts,
      paperAnalyses,
      weakTopics,
      publishedPapers,
    ] = await Promise.all([
      this.profileModel.findOne({ userId }).lean(),
      this.progressModel
        .find({ userId })
        .populate('lectureId', 'title duration topic')
        .sort({ lastWatchedAt: -1 })
        .lean(),
      this.lectureModel.countDocuments({ isPublished: true }),
      this.quizModel.find({ userId }).sort({ createdAt: -1 }).lean(),
      this.analysisModel.find({ userId }).sort({ createdAt: -1 }).lean(),
      this.weaknessModel.find({ userId }).sort({ accuracy: 1 }).lean(),
      this.genPaperModel
        .find({ isPublished: true })
        .sort({ createdAt: -1 })
        .limit(6)
        .lean(),
    ]);

    const lecturesWatched = lectureProgress.filter(
      (lp: any) => lp.completed || lp.progressPercent > 0,
    ).length;

    const completedQuizzes = quizAttempts.length;
    const avgQuizScore =
      completedQuizzes > 0
        ? Math.round(
            quizAttempts.reduce((sum, q: any) => sum + (q.percentage || 0), 0) /
              completedQuizzes,
          )
        : 0;

    const lectureRatio =
      totalPublishedLectures > 0
        ? Math.round((lecturesWatched / totalPublishedLectures) * 100)
        : 0;
    const overallProgress =
      completedQuizzes > 0 || lecturesWatched > 0
        ? Math.round((lectureRatio + avgQuizScore) / 2)
        : 0;

    return {
      user: req.user,
      profile: profile || null,
      stats: {
        lecturesWatched,
        totalPublishedLectures,
        completedQuizzes,
        avgQuizScore,
        pastPapersAnalyzed: paperAnalyses.length,
        weakTopicsCount: weakTopics.filter((w: any) => w.accuracy < 70).length,
        overallProgress,
      },
      recentQuizzes: quizAttempts.slice(0, 4),
      recentLectures: lectureProgress.slice(0, 4),
      recentAnalyses: paperAnalyses.slice(0, 3),
      weakTopics: weakTopics.slice(0, 4),
      publishedPapers,
    };
  }
}