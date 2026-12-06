/*
 * 이 파일이 하는 일: 업종 기본값과 병원이 선택한 구성을 구분하고, 같은 의미 ID로 사용 기능을 알려 줍니다.
 * 표시 문구가 바뀌어도 industry/configuration/기능 ID는 바꾸지 않습니다.
 */
const { badRequest, HttpError } = require('./errors');

const CONFIG_VERSION = 1;
const INDUSTRIES = {
  dental: { label: '치과', clinic: { insuranceNote: '' } },
  hanuiwon: {
    label: '한의원',
    clinic: { insuranceNote: '보험 적용 여부와 비용은 진료 후 담당자에게 확인해 주세요.' },
  },
};
const MODULE_IDS = ['board', 'checklists', 'comms', 'inventory', 'documents', 'hr', 'facility', 'expenses', 'assistant'];
const FEATURE_IDS = [...MODULE_IDS, 'facility.equipment', 'facility.sterilization', 'facility.compliance'];

function validateProfile(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw badRequest('업종 설정은 묶음으로 입력해 주세요.');
  for (const key of Object.keys(value)) {
    if (!['configVersion', 'industry', 'configuration', 'features'].includes(key)) throw badRequest(`알 수 없는 업종 설정 항목입니다: ${key}`);
  }
  if (value.configVersion !== CONFIG_VERSION) throw badRequest('지원하지 않는 설정 버전입니다.');
  if (typeof value.industry !== 'string' || !Object.hasOwn(INDUSTRIES, value.industry)) throw badRequest('업종은 dental 또는 hanuiwon으로 선택해 주세요.');
  if (!['a', 'b', 'c'].includes(value.configuration)) throw badRequest('구성은 a, b, c 중에서 선택해 주세요.');
  const features = value.features === undefined ? {} : value.features;
  if (!features || typeof features !== 'object' || Array.isArray(features)) throw badRequest('사용 기능 설정이 올바르지 않습니다.');
  for (const [id, enabled] of Object.entries(features)) {
    if (!FEATURE_IDS.includes(id) || typeof enabled !== 'boolean') throw badRequest(`사용 기능 설정이 올바르지 않습니다: ${id}`);
  }
  return { configVersion: CONFIG_VERSION, industry: value.industry, configuration: value.configuration, features: { ...features } };
}

function initialProfile() {
  const c = require('./config').config;
  return validateProfile({ configVersion: c.configVersion, industry: c.industry, configuration: c.configuration });
}

function getProfile() {
  const { getSetting } = require('./settings');
  return validateProfile(getSetting('profile') || initialProfile());
}

function profileView() {
  const p = getProfile();
  const features = Object.fromEntries(FEATURE_IDS.map((id) => [id, true]));
  features['facility.sterilization'] = p.industry === 'dental';
  Object.assign(features, p.features);
  for (const id of FEATURE_IDS) {
    if (id.includes('.') && !features[id.split('.')[0]]) features[id] = false;
  }
  if (!features['facility.equipment']) features['facility.sterilization'] = false;
  return {
    ...p,
    profileVersion: 1,
    industryLabel: INDUSTRIES[p.industry].label,
    features,
    connections: {
      manuals: { status: p.configuration === 'a' ? 'disabled' : 'reserved', active: false },
      clinical: { status: p.configuration === 'c' ? 'reserved' : 'disabled', active: false },
    },
  };
}

function isEnabled(id) {
  // 관리·로그인·AI 관문·대시보드 자체는 업무 기능 토글 대상이 아닙니다.
  if (['admin', 'auth', 'ai', 'dashboard'].includes(id)) return true;
  return profileView().features[id] === true;
}

function guard(id) {
  return (req, res, next) => {
    if (!isEnabled(id)) return next(new HttpError(404, '이 병원에서 사용하지 않는 기능입니다.', { feature: id }));
    next();
  };
}

function clinicDefaults() {
  return structuredClone(INDUSTRIES[getProfile().industry].clinic);
}

module.exports = { CONFIG_VERSION, INDUSTRIES, FEATURE_IDS, validateProfile, initialProfile, getProfile, profileView, clinicDefaults, isEnabled, guard };
