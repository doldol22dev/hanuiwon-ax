/* 이 파일이 하는 일: 병원 설치에 허용된 AI 주소만 저장·전송에 사용하게 합니다. */
const cfg = require('../core/config');
const { HttpError } = require('../core/errors');

const OFFICIAL = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com',
  gemini: 'https://generativelanguage.googleapis.com',
};
const denied = () => new HttpError(400, '허용되지 않은 AI 주소입니다. 설치 담당자가 이 병원의 허용 주소를 확인해 주세요.', { kind: 'address_policy' });

function normalize(value) {
  let url;
  try { url = new URL(value); } catch { throw denied(); }
  if (url.username || url.password || url.search || url.hash ||
      !(url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)))) throw denied();
  return url.href.replace(/\/+$/, '');
}

function addressPolicy() {
  const configured = cfg.config.aiAllowedOpenaiBaseUrls;
  if (!Array.isArray(configured)) throw denied();
  return { openaiBaseUrls: [...new Set([OFFICIAL.openai, ...configured.map(normalize)])] };
}

function providerAddress(provider, baseUrl = '') {
  if (!Object.hasOwn(OFFICIAL, provider)) throw denied();
  const address = baseUrl ? normalize(baseUrl) : OFFICIAL[provider];
  const allowed = provider === 'openai' ? addressPolicy().openaiBaseUrls : [OFFICIAL[provider]];
  if (!allowed.includes(address)) throw denied();
  return address;
}

module.exports = { providerAddress, addressPolicy };
