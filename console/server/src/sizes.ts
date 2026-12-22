import type { SizeId, SizeOption } from './api-types.js';

// The tested Rocky Linux disk is 32 GiB, so the smallest size cannot be smaller than that.
export const SIZES: Record<SizeId, SizeOption> = {
  small: { id: 'small', cores: 1, memoryMb: 2048, diskGb: 32 },
  medium: { id: 'medium', cores: 2, memoryMb: 4096, diskGb: 48 },
  large: { id: 'large', cores: 4, memoryMb: 8192, diskGb: 64 },
};
