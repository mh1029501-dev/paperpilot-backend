import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { JwtAuthGuard } from '../auth/guards';
import { classifyLearningLevel } from '../ai/syllabus-paper.service';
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
      topicReports,
      publishedPapers,
      personalizedPapers,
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
      this.weaknessModel
        .find({ userId })
        .sort({ priorityScore: -1, accuracy: 1 })
        .lean(),
      this.genPaperModel
        .find({ isPublished: true, isPersonalized: { $ne: true } })
        .sort({ createdAt: -1 })
        .limit(6)
        .lean(),
      this.genPaperModel
        .find({ userId: new Types.ObjectId(userId) })
        .sort({ createdAt: -1 })
        .limit(5)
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
    const learningLevel = classifyLearningLevel(avgQuizScore);

    const lectureRatio =
      totalPublishedLectures > 0
        ? Math.round((lecturesWatched / totalPublishedLectures) * 100)
        : 0;
    const overallProgress =
      completedQuizzes > 0 || lecturesWatched > 0
        ? Math.round((lectureRatio + avgQuizScore) / 2)
        : 0;

    const strongTopics = topicReports.filter((w: any) => w.accuracy >= 80);
    const weakTopics = topicReports.filter((w: any) => w.accuracy < 80);

    return {
      user: req.user,
      profile: profile || null,
      stats: {
        lecturesWatched,
        totalPublishedLectures,
        completedQuizzes,
        avgQuizScore,
        learningLevel,
        pastPapersAnalyzed: paperAnalyses.length,
        weakTopicsCount: weakTopics.length,
        strongTopicsCount: strongTopics.length,
        personalizedPapersCount: personalizedPapers.length,
        overallProgress,
      },
      recentQuizzes: quizAttempts.slice(0, 4),
      recentLectures: lectureProgress.slice(0, 4),
      recentAnalyses: paperAnalyses.slice(0, 3),
      weakTopics: weakTopics.slice(0, 5),
      strongTopics: strongTopics.slice(0, 5),
      publishedPapers,
      personalizedPapers,
    };
  }
}