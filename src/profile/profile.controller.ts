import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import * as bcrypt from 'bcryptjs';
import { JwtAuthGuard } from '../auth/guards';
import {
  User,
  UserDocument,
  StudentProfile,
  StudentProfileDocument,
} from '../schemas/schemas';

@UseGuards(JwtAuthGuard)
@Controller('profile')
export class ProfileController {
  constructor(
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    @InjectModel(StudentProfile.name)
    private profileModel: Model<StudentProfileDocument>,
  ) {}

  @Get()
  async getProfile(@Req() req: any) {
    let profile: any = await this.profileModel
      .findOne({ userId: req.user.id })
      .lean();
    if (!profile) {
      profile = await this.profileModel.create({ userId: req.user.id });
    }
    return { user: req.user, profile };
  }

  @Put()
  async updateProfile(@Req() req: any, @Body() body: any) {
    const fullName = (body.fullName || '').trim();
    if (!fullName) {
      throw new BadRequestException('Full Name cannot be empty.');
    }

    const updatedUser = await this.userModel
      .findByIdAndUpdate(req.user.id, { fullName }, { new: true })
      .select('-passwordHash')
      .lean();

    const updatedProfile = await this.profileModel
      .findOneAndUpdate(
        { userId: req.user.id },
        {
          avatarUrl: body.avatarUrl ?? '',
          educationLevel: body.educationLevel || 'Matric (SSC)',
          className: body.className || 'Class 9',
          boardName: body.boardName || 'FBISE',
          subjects: Array.isArray(body.subjects) ? body.subjects : [],
          institution: (body.institution || '').trim(),
        },
        { new: true, upsert: true },
      )
      .lean();

    return {
      message: 'Profile updated successfully.',
      user: {
        id: updatedUser!._id.toString(),
        fullName: updatedUser!.fullName,
        email: updatedUser!.email,
        role: updatedUser!.role,
        createdAt: (updatedUser as any).createdAt,
      },
      profile: updatedProfile,
    };
  }

  @Put('password')
  async changePassword(@Req() req: any, @Body() body: any) {
    const { currentPassword, newPassword, confirmNewPassword } = body;
    if (!currentPassword || !newPassword || !confirmNewPassword) {
      throw new BadRequestException('All password fields are required.');
    }
    if (newPassword.length < 6) {
      throw new BadRequestException(
        'New password must be at least 6 characters.',
      );
    }
    if (newPassword !== confirmNewPassword) {
      throw new BadRequestException('New passwords do not match.');
    }

    const user = await this.userModel.findById(req.user.id);
    if (!user) throw new NotFoundException('User not found.');

    const valid = await bcrypt.compare(currentPassword, user.passwordHash);
    if (!valid) {
      throw new BadRequestException('Current password is incorrect.');
    }

    user.passwordHash = await bcrypt.hash(newPassword, 10);
    await user.save();

    return { message: 'Password updated successfully.' };
  }
}