import { RedisService } from '../modules/redis/redis.service';

export const DOCTOR_CATALOG_CACHE_PREFIX = 'catalog:doctors:';

/**
 * Xoá toàn bộ cache liên quan đến danh sách, hồ sơ và lịch trống của bác sĩ
 * để khi quản trị khoá/mở khoá bác sĩ, phía bệnh nhân cập nhật ngay lập tức.
 */
export async function invalidateDoctorVisibilityCaches(
  redis?: Partial<Pick<RedisService, 'delByPrefix' | 'incr'>>,
): Promise<void> {
  if (!redis) return;

  const tasks: Promise<unknown>[] = [];
  if (typeof redis.delByPrefix === 'function') {
    tasks.push(
      redis.delByPrefix(DOCTOR_CATALOG_CACHE_PREFIX),
      redis.delByPrefix('booking:catalog:doctors:'),
      redis.delByPrefix('booking:options:'),
      redis.delByPrefix('booking:window:'),
      redis.delByPrefix('booking:dates:'),
      redis.delByPrefix('booking:slots:'),
      redis.delByPrefix('consultation:doctors'),
      redis.delByPrefix('consultation:slots:'),
    );
  }
  if (typeof redis.incr === 'function') {
    tasks.push(redis.incr('booking:version'));
  }

  await Promise.all(tasks);
}
