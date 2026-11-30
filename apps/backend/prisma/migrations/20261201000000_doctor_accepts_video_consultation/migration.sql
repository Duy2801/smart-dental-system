-- Admin bật/tắt bác sĩ nhận tư vấn video trực tuyến (mặc định: có nhận, giữ nguyên hành vi cũ)
ALTER TABLE "doctors" ADD COLUMN "accepts_video_consultation" BOOLEAN NOT NULL DEFAULT true;
