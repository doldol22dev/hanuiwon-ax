# 제3자 고지와 동봉 목록

기준: 2026-10-19 이 한의원 a 작업 폴더의 실제 파일. [NOTICE](NOTICE), [루트 LICENSE](LICENSE), [기계 대조 목록](docs/licenses/manifest.json).
원본 DentalAX의 2026-10-18 조사 수치를 그대로 옮긴 것이 아닙니다. 현재 잠금과 설치 메타데이터 66개가 이름·버전·license에서 일치합니다.

## 브라우저에 동봉된 외부 자산

| 구성요소 | 실제 코드·자산 | 버전 근거와 한계 | 원문 고지 |
|---|---|---|---|
| Preact | public/vendor/preact-htm.js | 주석 10.x; 정확한 patch 미확인 | [MIT](public/vendor/PREACT-LICENSE.txt), Jason Miller |
| htm | 위와 같은 번들 | 주석 3.1.1; 원본 배포물 동일성 미확인 | [Apache-2.0](public/vendor/HTM-LICENSE.txt), Google Inc. |
| Lucide / Feather 유래 부분 | public/js/ui/icons-data.js | 주석 v1.57.0; 개별 아이콘 계보·이름 변경 대응 미확인 | [ISC + 해당 부분 MIT](public/js/ui/LUCIDE-LICENSE.txt), Lucide Contributors / Cole Bemis |
| Pretendard Variable | public/fonts/PretendardVariable.woff2 | 정확 버전 미확인 | [OFL-1.1](public/fonts/PRETENDARD-LICENSE.txt), Kil Hyung-jin, Reserved Font Name Pretendard |

4개 구성요소가 3개 자산 파일에 들어 있습니다. 원문 4개와 번들 첫 주석을 그대로 보존합니다.
Lucide의 ISC와 Feather 해당 부분의 MIT는 선택 가능한 둘 중 하나가 아니라 함께 유지할 고지입니다.
폰트는 단독 판매 금지, 묶음 배포 시 원문 동봉, 수정판 Reserved Font Name 제한과 OFL 유지 조건이 있습니다. 앱 전체를 OFL로 바꾸라는 뜻은 아닙니다.
Apache 원문은 라이선스 제공·수정 표시·관련 귀속 유지와 원본 NOTICE가 있을 때의 포함 조건, 상표권 제한을 담습니다.
현재 vendor에는 별도 NOTICE가 없습니다. 이것만으로 htm 원본 배포물에도 추가 NOTICE가 없었다고 단정하지 않습니다.

## 운영 npm 의존성 전체

package-lock.json v3의 루트 제외 66개 중 운영 65개: MIT 60, ISC 4, BSD-3-Clause 1. 직접 의존성은 express@5.3.0이고 나머지 64개는 전이 의존성입니다.
아래 각 행은 고유 설치 경로 1개입니다. node_modules의 실제 원문을 docs/licenses/npm/에 동봉했으며, 허가 조건·면책까지 포함한 원문이 아래 저작권 요약보다 우선합니다. BSD 원문의 홍보·보증 이름 사용 제한도 유지됩니다.
사본은 원문 내용 그대로이며 `is-promise/LICENSE`만 원본에 없던 마지막 줄바꿈(LF)이 붙습니다. 기존 원본 파일은 바꾸지 않습니다.

| 잠금 설치 경로 | 정확 버전 | 잠금 license | 원문 저작권 표기 | 동봉 본문 |
|---|---|---|---|---|
| `node_modules/accepts` | 2.0.0 | MIT | Copyright (c) 2014 Jonathan Ong <me@jongleberry.com><br>Copyright (c) 2015 Douglas Christopher Wilson <doug@somethingdoug.com> | [원문](docs/licenses/npm/accepts/LICENSE) |
| `node_modules/body-parser` | 2.3.0 | MIT | Copyright (c) 2014 Jonathan Ong <me@jongleberry.com><br>Copyright (c) 2014-2015 Douglas Christopher Wilson <doug@somethingdoug.com> | [원문](docs/licenses/npm/body-parser/LICENSE) |
| `node_modules/bytes` | 3.1.2 | MIT | Copyright (c) 2012-2014 TJ Holowaychuk <tj@vision-media.ca><br>Copyright (c) 2015 Jed Watson <jed.watson@me.com> | [원문](docs/licenses/npm/bytes/LICENSE) |
| `node_modules/call-bind-apply-helpers` | 1.0.2 | MIT | Copyright (c) 2024 Jordan Harband | [원문](docs/licenses/npm/call-bind-apply-helpers/LICENSE) |
| `node_modules/call-bound` | 1.0.4 | MIT | Copyright (c) 2024 Jordan Harband | [원문](docs/licenses/npm/call-bound/LICENSE) |
| `node_modules/content-disposition` | 2.0.1 | MIT | Copyright (c) 2014-2017 Douglas Christopher Wilson | [원문](docs/licenses/npm/content-disposition/LICENSE) |
| `node_modules/content-type` | 2.1.0 | MIT | Copyright (c) 2015 Douglas Christopher Wilson | [원문](docs/licenses/npm/content-type/LICENSE) |
| `node_modules/cookie` | 0.7.2 | MIT | Copyright (c) 2012-2014 Roman Shtylman <shtylman@gmail.com><br>Copyright (c) 2015 Douglas Christopher Wilson <doug@somethingdoug.com> | [원문](docs/licenses/npm/cookie/LICENSE) |
| `node_modules/cookie-signature` | 1.2.2 | MIT | Copyright (c) 2012–2024 LearnBoost <tj@learnboost.com> and other contributors; | [원문](docs/licenses/npm/cookie-signature/LICENSE) |
| `node_modules/debug` | 4.4.3 | MIT | Copyright (c) 2014-2017 TJ Holowaychuk <tj@vision-media.ca><br>Copyright (c) 2018-2021 Josh Junon | [원문](docs/licenses/npm/debug/LICENSE) |
| `node_modules/depd` | 2.0.0 | MIT | Copyright (c) 2014-2018 Douglas Christopher Wilson | [원문](docs/licenses/npm/depd/LICENSE) |
| `node_modules/dunder-proto` | 1.0.1 | MIT | Copyright (c) 2024 ECMAScript Shims | [원문](docs/licenses/npm/dunder-proto/LICENSE) |
| `node_modules/ee-first` | 1.1.1 | MIT | Copyright (c) 2014 Jonathan Ong me@jongleberry.com | [원문](docs/licenses/npm/ee-first/LICENSE) |
| `node_modules/encodeurl` | 2.0.0 | MIT | Copyright (c) 2016 Douglas Christopher Wilson | [원문](docs/licenses/npm/encodeurl/LICENSE) |
| `node_modules/es-define-property` | 1.0.1 | MIT | Copyright (c) 2024 Jordan Harband | [원문](docs/licenses/npm/es-define-property/LICENSE) |
| `node_modules/es-errors` | 1.3.0 | MIT | Copyright (c) 2024 Jordan Harband | [원문](docs/licenses/npm/es-errors/LICENSE) |
| `node_modules/es-object-atoms` | 1.1.2 | MIT | Copyright (c) 2024 Jordan Harband | [원문](docs/licenses/npm/es-object-atoms/LICENSE) |
| `node_modules/escape-html` | 1.0.3 | MIT | Copyright (c) 2012-2013 TJ Holowaychuk<br>Copyright (c) 2015 Andreas Lubbe<br>Copyright (c) 2015 Tiancheng "Timothy" Gu | [원문](docs/licenses/npm/escape-html/LICENSE) |
| `node_modules/etag` | 1.8.1 | MIT | Copyright (c) 2014-2016 Douglas Christopher Wilson | [원문](docs/licenses/npm/etag/LICENSE) |
| `node_modules/express` | 5.3.0 | MIT | Copyright (c) 2009-2014 TJ Holowaychuk <tj@vision-media.ca><br>Copyright (c) 2013-2014 Roman Shtylman <shtylman+expressjs@gmail.com><br>Copyright (c) 2014-2015 Douglas Christopher Wilson <doug@somethingdoug.com> | [원문](docs/licenses/npm/express/LICENSE) |
| `node_modules/finalhandler` | 2.1.1 | MIT | Copyright (c) 2014-2022 Douglas Christopher Wilson <doug@somethingdoug.com> | [원문](docs/licenses/npm/finalhandler/LICENSE) |
| `node_modules/forwarded` | 0.2.0 | MIT | Copyright (c) 2014-2017 Douglas Christopher Wilson | [원문](docs/licenses/npm/forwarded/LICENSE) |
| `node_modules/fresh` | 2.0.0 | MIT | Copyright (c) 2012 TJ Holowaychuk <tj@vision-media.ca><br>Copyright (c) 2016-2017 Douglas Christopher Wilson <doug@somethingdoug.com> | [원문](docs/licenses/npm/fresh/LICENSE) |
| `node_modules/function-bind` | 1.1.2 | MIT | Copyright (c) 2013 Raynos. | [원문](docs/licenses/npm/function-bind/LICENSE) |
| `node_modules/get-intrinsic` | 1.3.0 | MIT | Copyright (c) 2020 Jordan Harband | [원문](docs/licenses/npm/get-intrinsic/LICENSE) |
| `node_modules/get-proto` | 1.0.1 | MIT | Copyright (c) 2025 Jordan Harband | [원문](docs/licenses/npm/get-proto/LICENSE) |
| `node_modules/gopd` | 1.2.0 | MIT | Copyright (c) 2022 Jordan Harband | [원문](docs/licenses/npm/gopd/LICENSE) |
| `node_modules/has-symbols` | 1.1.0 | MIT | Copyright (c) 2016 Jordan Harband | [원문](docs/licenses/npm/has-symbols/LICENSE) |
| `node_modules/hasown` | 2.0.4 | MIT | Copyright (c) Jordan Harband and contributors | [원문](docs/licenses/npm/hasown/LICENSE) |
| `node_modules/http-errors` | 2.0.1 | MIT | Copyright (c) 2014 Jonathan Ong me@jongleberry.com<br>Copyright (c) 2016 Douglas Christopher Wilson doug@somethingdoug.com | [원문](docs/licenses/npm/http-errors/LICENSE) |
| `node_modules/iconv-lite` | 0.7.3 | MIT | Copyright (c) 2011 Alexander Shtuchkin | [원문](docs/licenses/npm/iconv-lite/LICENSE) |
| `node_modules/inherits` | 2.0.4 | ISC | Copyright (c) Isaac Z. Schlueter | [원문](docs/licenses/npm/inherits/LICENSE) |
| `node_modules/ipaddr.js` | 1.9.1 | MIT | Copyright (C) 2011-2017 whitequark <whitequark@whitequark.org> | [원문](docs/licenses/npm/ipaddr.js/LICENSE) |
| `node_modules/is-promise` | 4.0.0 | MIT | Copyright (c) 2014 Forbes Lindesay | [원문](docs/licenses/npm/is-promise/LICENSE) |
| `node_modules/math-intrinsics` | 1.1.0 | MIT | Copyright (c) 2024 ECMAScript Shims | [원문](docs/licenses/npm/math-intrinsics/LICENSE) |
| `node_modules/media-typer` | 1.1.1 | MIT | Copyright (c) 2014-2017 Douglas Christopher Wilson | [원문](docs/licenses/npm/media-typer/LICENSE) |
| `node_modules/merge-descriptors` | 2.0.0 | MIT | Copyright (c) Jonathan Ong <me@jongleberry.com><br>Copyright (c) Douglas Christopher Wilson <doug@somethingdoug.com><br>Copyright (c) Sindre Sorhus <sindresorhus@gmail.com> (https://sindresorhus.com) | [원문](docs/licenses/npm/merge-descriptors/license) |
| `node_modules/mime-db` | 1.54.0 | MIT | Copyright (c) 2014 Jonathan Ong <me@jongleberry.com><br>Copyright (c) 2015-2022 Douglas Christopher Wilson <doug@somethingdoug.com> | [원문](docs/licenses/npm/mime-db/LICENSE) |
| `node_modules/mime-types` | 3.0.2 | MIT | Copyright (c) 2014 Jonathan Ong <me@jongleberry.com><br>Copyright (c) 2015 Douglas Christopher Wilson <doug@somethingdoug.com> | [원문](docs/licenses/npm/mime-types/LICENSE) |
| `node_modules/ms` | 2.1.3 | MIT | Copyright (c) 2020 Vercel, Inc. | [원문](docs/licenses/npm/ms/license.md) |
| `node_modules/negotiator` | 1.1.0 | MIT | Copyright (c) 2012-2014 Federico Romero<br>Copyright (c) 2012-2014 Isaac Z. Schlueter<br>Copyright (c) 2014-2015 Douglas Christopher Wilson | [원문](docs/licenses/npm/negotiator/LICENSE) |
| `node_modules/object-inspect` | 1.13.4 | MIT | Copyright (c) 2013 James Halliday | [원문](docs/licenses/npm/object-inspect/LICENSE) |
| `node_modules/on-finished` | 2.4.1 | MIT | Copyright (c) 2013 Jonathan Ong <me@jongleberry.com><br>Copyright (c) 2014 Douglas Christopher Wilson <doug@somethingdoug.com> | [원문](docs/licenses/npm/on-finished/LICENSE) |
| `node_modules/once` | 1.4.0 | ISC | Copyright (c) Isaac Z. Schlueter and Contributors | [원문](docs/licenses/npm/once/LICENSE) |
| `node_modules/parseurl` | 1.3.3 | MIT | Copyright (c) 2014 Jonathan Ong <me@jongleberry.com><br>Copyright (c) 2014-2017 Douglas Christopher Wilson <doug@somethingdoug.com> | [원문](docs/licenses/npm/parseurl/LICENSE) |
| `node_modules/path-to-regexp` | 8.4.2 | MIT | Copyright (c) 2014 Blake Embrey (hello@blakeembrey.com) | [원문](docs/licenses/npm/path-to-regexp/LICENSE) |
| `node_modules/proxy-addr` | 2.0.8 | MIT | Copyright (c) 2014-2016 Douglas Christopher Wilson | [원문](docs/licenses/npm/proxy-addr/LICENSE) |
| `node_modules/qs` | 6.16.1 | BSD-3-Clause | Copyright (c) 2014, Nathan LaFreniere and other [contributors](https://github.com/ljharb/qs/graphs/contributors) | [원문](docs/licenses/npm/qs/LICENSE.md) |
| `node_modules/range-parser` | 1.3.0 | MIT | Copyright (c) 2012-2014 TJ Holowaychuk <tj@vision-media.ca><br>Copyright (c) 2015-2016 Douglas Christopher Wilson <doug@somethingdoug.com | [원문](docs/licenses/npm/range-parser/LICENSE) |
| `node_modules/raw-body` | 3.0.2 | MIT | Copyright (c) 2013-2014 Jonathan Ong <me@jongleberry.com><br>Copyright (c) 2014-2022 Douglas Christopher Wilson <doug@somethingdoug.com> | [원문](docs/licenses/npm/raw-body/LICENSE) |
| `node_modules/router` | 2.2.0 | MIT | Copyright (c) 2013 Roman Shtylman<br>Copyright (c) 2014-2022 Douglas Christopher Wilson | [원문](docs/licenses/npm/router/LICENSE) |
| `node_modules/safer-buffer` | 2.1.2 | MIT | Copyright (c) 2018 Nikita Skovoroda <chalkerx@gmail.com> | [원문](docs/licenses/npm/safer-buffer/LICENSE) |
| `node_modules/send` | 1.2.1 | MIT | Copyright (c) 2012 TJ Holowaychuk<br>Copyright (c) 2014-2022 Douglas Christopher Wilson | [원문](docs/licenses/npm/send/LICENSE) |
| `node_modules/serve-static` | 2.2.1 | MIT | Copyright (c) 2010 Sencha Inc.<br>Copyright (c) 2011 LearnBoost<br>Copyright (c) 2011 TJ Holowaychuk<br>Copyright (c) 2014-2016 Douglas Christopher Wilson | [원문](docs/licenses/npm/serve-static/LICENSE) |
| `node_modules/setprototypeof` | 1.2.0 | ISC | Copyright (c) 2015, Wes Todd | [원문](docs/licenses/npm/setprototypeof/LICENSE) |
| `node_modules/side-channel` | 1.1.1 | MIT | Copyright (c) 2019 Jordan Harband | [원문](docs/licenses/npm/side-channel/LICENSE) |
| `node_modules/side-channel-list` | 1.0.1 | MIT | Copyright (c) 2024 Jordan Harband | [원문](docs/licenses/npm/side-channel-list/LICENSE) |
| `node_modules/side-channel-map` | 1.0.1 | MIT | Copyright (c) 2024 Jordan Harband | [원문](docs/licenses/npm/side-channel-map/LICENSE) |
| `node_modules/side-channel-weakmap` | 1.0.2 | MIT | Copyright (c) 2019 Jordan Harband | [원문](docs/licenses/npm/side-channel-weakmap/LICENSE) |
| `node_modules/statuses` | 2.0.2 | MIT | Copyright (c) 2014 Jonathan Ong <me@jongleberry.com><br>Copyright (c) 2016 Douglas Christopher Wilson <doug@somethingdoug.com> | [원문](docs/licenses/npm/statuses/LICENSE) |
| `node_modules/toidentifier` | 1.0.1 | MIT | Copyright (c) 2016 Douglas Christopher Wilson <doug@somethingdoug.com> | [원문](docs/licenses/npm/toidentifier/LICENSE) |
| `node_modules/type-is` | 2.1.0 | MIT | Copyright (c) 2014 Jonathan Ong <me@jongleberry.com><br>Copyright (c) 2014-2015 Douglas Christopher Wilson <doug@somethingdoug.com> | [원문](docs/licenses/npm/type-is/LICENSE) |
| `node_modules/unpipe` | 1.0.0 | MIT | Copyright (c) 2015 Douglas Christopher Wilson <doug@somethingdoug.com> | [원문](docs/licenses/npm/unpipe/LICENSE) |
| `node_modules/vary` | 1.1.2 | MIT | Copyright (c) 2014-2017 Douglas Christopher Wilson | [원문](docs/licenses/npm/vary/LICENSE) |
| `node_modules/wrappy` | 1.0.2 | ISC | Copyright (c) Isaac Z. Schlueter and Contributors | [원문](docs/licenses/npm/wrappy/LICENSE) |

## 개발 도구와 제외 범위

playwright-core@1.64.1은 dev:true, Apache-2.0입니다. 이 작업 폴더에는 실제 설치되어 있습니다(원본의 미설치 보고와 다름).
설치본 LICENSE에는 Microsoft Corporation / Google Inc. 귀속이 있고 NOTICE에는 Microsoft와 Puppeteer 유래 고지가 있습니다.
개발 배포물을 함께 넘길 때는 node_modules/playwright-core/LICENSE, NOTICE, ThirdPartyNotices.txt와 lib/serverRegistry.js.LICENSE, lib/utilsBundle.js.LICENSE, lib/webp_codec.LICENSE도 보존하세요.
이는 운영 65개에 합산하지 않으며, 위 고지를 뺀 개발 패키지를 별도 배포해도 된다는 허가는 아닙니다. 개발 도구 내부의 모든 구성요소·브라우저 실행 파일은 이번 운영 인벤토리의 전수 감사 대상이 아닙니다.
Node.js·내장 SQLite·OS·별도 브라우저는 외부 실행 환경으로, 이 npm/브라우저 자산 집계에 넣거나 프로젝트 Unlicense로 재허가하지 않습니다.

## 확인 범위와 남은 출처

public 전체 파일 목록을 확인하고 vendor 번들, 아이콘, 폰트 및 연결 지점을 대조했습니다. 앱 JS/CSS와 favicon.svg에는 위 목록 외 독립 제3자 귀속이 확인되지 않았습니다.
favicon은 DentalAX 아이콘이라고만 표시하며 CSS 내장 SVG도 개별 원저작자 근거가 없습니다. 독자 저작물임을 입증하거나 누락된 허가를 새로 부여한 것은 아닙니다.
Preact/Pretendard의 정확 버전, vendor 원본과 수정 이력, htm의 원배포 추가 귀속, 선택 아이콘의 개별 계보는 미확인입니다.
잠금 license 필드는 모든 내장 코드의 권리관계를 보장하지 않습니다. 이 문서는 실제 동봉 고지의 대응표이며 법적 최종 적합성 인증·운영 배포 확인이 아닙니다.
배포 구성이 바뀌면 잠금/설치본·자산과 원문을 다시 대조하고, NOTICE·이 목록·docs/licenses/ 및 public 원문을 함께 전달하세요.
