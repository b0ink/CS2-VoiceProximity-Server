import { Request, Response, Router } from 'express';
import jwt from 'jsonwebtoken';
import { DOMAIN, IS_PRODUCTION, JWT_SECRET_KEY } from '../config';
import { JwtAuthPayload, SteamOpenIDParams } from '../types';

const router = Router();

// Current clients put a one-time login code ("state") in return_to and only accept the
// cs2-proximity-chat:// link back if it carries the same code. That stops a website from logging
// someone's app into another account. Older clients send no state, which is still accepted.
const LOGIN_STATE_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;

router.get('/verify-steam', async (req: Request, res: Response) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  const state = url.searchParams.get('state');
  if (state !== null && !LOGIN_STATE_PATTERN.test(state)) {
    return res.render('auth-failed');
  }

  const params: SteamOpenIDParams = {
    ns: url.searchParams.get('openid.ns') || undefined,
    mode: url.searchParams.get('openid.mode') || undefined,
    op_endpoint: url.searchParams.get('openid.op_endpoint') || undefined,
    claimed_id: url.searchParams.get('openid.claimed_id') || undefined,
    identity: url.searchParams.get('openid.identity') || undefined,
    return_to: url.searchParams.get('openid.return_to') || undefined,
    response_nonce: url.searchParams.get('openid.response_nonce') || undefined,
    assoc_handle: url.searchParams.get('openid.assoc_handle') || undefined,
    signed: url.searchParams.get('openid.signed') || undefined,
    sig: url.searchParams.get('openid.sig') || undefined,
  };

  const steamId64 = params.identity?.split('.com/openid/id/')[1];
  const isPayloadValid = await validateSteamAuth(params, state);

  if (!isPayloadValid || !steamId64) {
    return res.render('auth-failed');
  }

  const jwtPayload: JwtAuthPayload = {
    steamId: steamId64,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 7,
    aud: DOMAIN,
  };

  try {
    const token = jwt.sign(jwtPayload, JWT_SECRET_KEY);
    res
      .cookie('token', token, {
        httpOnly: true,
        secure: IS_PRODUCTION,
        maxAge: 1000 * 60 * 60 * 24 * 7, // 7 days
        sameSite: 'lax',
      })
      .render('auth-success', {
        redirectUrl: `${process.env.REDIRECT_URL_PROTOCOL}?token=${token}${state ? `&state=${state}` : ''}`,
      });
  } catch (e) {
    console.error(e);
    return res.render('auth-failed');
  }
});

async function validateSteamAuth(
  payload: SteamOpenIDParams,
  state: string | null,
): Promise<boolean> {
  // return_to is signed by Steam, so requiring the state inside it to equal the one in the
  // request means the state we echo back is the one the client started this login with.
  const expectedReturnTo =
    `${DOMAIN.replace(/\/+$/, '')}/verify-steam` + (state ? `?state=${state}` : '');
  if (payload.return_to !== expectedReturnTo || !payload.signed?.split(',').includes('return_to')) {
    return false;
  }

  const params = new URLSearchParams({
    'openid.ns': payload.ns!,
    'openid.op_endpoint': payload.op_endpoint!,
    'openid.claimed_id': payload.claimed_id!,
    'openid.identity': payload.identity!,
    'openid.return_to': payload.return_to!,
    'openid.response_nonce': payload.response_nonce!,
    'openid.assoc_handle': payload.assoc_handle!,
    'openid.signed': payload.signed!,
    'openid.sig': payload.sig!,
    'openid.mode': 'check_authentication',
  });

  const response = await fetch('https://steamcommunity.com/openid/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
  });

  const text = await response.text();
  // console.log(`Validating steam auth response:\n---\n${text}\n---`);
  return text.includes('is_valid:true');
}

export default router;
