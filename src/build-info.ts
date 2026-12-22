export interface BuildInfo {
  version: string;
  sourceRevision: string;
  buildTimestamp: string;
  buildId: string;
}

export const buildInfo = __R4_BUILD_INFO__;
