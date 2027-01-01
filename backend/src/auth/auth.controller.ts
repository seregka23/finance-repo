import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { AuthService } from './auth.service.js';
import { lifetime } from './auth.crypto.js';
import { cookieToken, origin, pendingCookie } from './auth.http.js';

@Controller('api/v1/auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}
  @Get('config') config() {
    return { configured: true, signInUrl: null, signOutUrl: null };
  }
  private cookie(
    req: Request,
    res: Response,
    name: string,
    value: string,
    age: number,
  ) {
    res.setHeader(
      'Set-Cookie',
      `${name}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${age}${origin(req).protocol === 'https:' ? '; Secure' : ''}`,
    );
  }
  @Post('register') @HttpCode(202) async register(
    @Body() body: unknown,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const browser = await this.auth.register(
      body,
      req.get('x-internal-client-ip') ?? '',
      origin(req).origin,
    );
    if (browser) this.cookie(req, res, 'finance_pending', browser, 900);
    return { pending: true };
  }
  @Post('login') @HttpCode(200) async login(
    @Body() body: unknown,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.auth.login(
      body,
      req.get('x-internal-client-ip') ?? '',
      origin(req).origin,
    );
    if ('pending' in result) {
      if (result.browser)
        this.cookie(req, res, 'finance_pending', result.browser, 900);
      res.status(202);
      return { pending: true };
    }
    this.cookie(req, res, 'finance_session', result.token, lifetime);
    return { user: { email: result.email } };
  }
  @Post('request-recovery') @HttpCode(204) async requestRecovery(
    @Body() body: unknown,
    @Req() req: Request,
  ) {
    await this.auth.requestRecovery(
      body,
      req.get('x-internal-client-ip') ?? '',
      origin(req).origin,
    );
  }
  @Post('confirm') @HttpCode(200) async confirm(
    @Body() body: unknown,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.auth.confirm(
      body,
      req.get('x-internal-client-ip') ?? '',
      pendingCookie(req),
    );
    this.cookie(req, res, 'finance_session', result.token, lifetime);
    return { user: { email: result.email } };
  }
  @Post('recover') @HttpCode(204) async recover(
    @Body() body: unknown,
    @Req() req: Request,
  ) {
    await this.auth.recover(body, req.get('x-internal-client-ip') ?? '');
  }
  @Post('logout') @HttpCode(204) async logout(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    await this.auth.logout(cookieToken(req));
    this.cookie(req, res, 'finance_session', '', 0);
  }
}
