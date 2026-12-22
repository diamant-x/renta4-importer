import type { BuildInfo } from './build-info';

declare global {
  const __R4_BUILD_INFO__: BuildInfo;
}

export {};
