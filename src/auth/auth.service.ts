import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import * as bcrypt from 'bcryptjs';
import {
  User,
  UserDocument,
  StudentProfile,
  StudentProfileDocument,
} from '../schemas/schemas';

@Injectable()
export class AuthService {
  constructor(
    private jwtService: JwtService,
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    @InjectModel(StudentProfile.name)
    private profileModel: Model<StudentProfileDocument>,
  ) {}

  async register(dto: any) {
    const fullName = (dto.fullName || '').trim();
    const email = (dto.email || '').trim().toLowerCase();
    const password = dto.password || '';
    const confirmPassword = dto.confirmPassword || '';
    const className = dto.className || 'Class 9';
    const boardName = dto.boardName || 'FBISE';

    if (!fullName || !email || !password || !confirmPassword) {
      throw new BadRequestException('All fields are required.');
    }
    if (password.length < 6) {
      throw new BadRequestException('Password must be at least 6 characters.');
    }
    if (password !== confirmPassword) {
      throw new BadRequestException('Passwords do not match.');
    }

    const existing = await this.userModel.findOne({ email });
    if (existing) {
      throw new ConflictException('Email is already registered.');
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const user = await this.userModel.create({
      fullName,
      email,
      passwordHash,
      role: 'STUDENT',
      isActive: true,
    });

    const profile = await this.profileModel.create({
      userId: user._id,
      className,
      boardName,
      educationLevel:
        className === 'Class 11' || className === 'Class 12'
          ? 'Intermediate (HSSC)'
          : 'Matric (SSC)',
      subjects: ['Physics', 'Mathematics'],
    });

    const access_token = await this.jwtService.signAsync({
      userId: user._id.toString(),
      role: user.role,
    });

    return {
      access_token,
      user: {
        id: user._id.toString(),
        fullName: user.fullName,
        email: user.email,
        role: user.role,
      },
      profile,
    };
  }

  async login(dto: any) {
    const email = (dto.email || '').trim().toLowerCase();
    const password = dto.password || '';

    if (!email || !password) {
      throw new BadRequestException('Email and password are required.');
    }

    const user = await this.userModel.findOne({ email });
    if (!user) {
      throw new UnauthorizedException('Invalid email or password.');
    }

    const valid = await bcrypt.compare(password, user.passwordHash);
    if (!valid) {
      throw new UnauthorizedException('Invalid email or password.');
    }

    if (!user.isActive) {
      throw new ForbiddenException('Your account has been deactivated by Admin.');
    }

    const profile = await this.profileModel.findOne({ userId: user._id }).lean();

    const access_token = await this.jwtService.signAsync({
      userId: user._id.toString(),
      role: user.role,
    });

    return {
      access_token,
      user: {
        id: user._id.toString(),
        fullName: user.fullName,
        email: user.email,
        role: user.role,
      },
      profile: profile || null,
    };
  }

  async getMe(user: any) {
    const profile = await this.profileModel.findOne({ userId: user.id }).lean();
    return { user, profile: profile || null };
  }
}