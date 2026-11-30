import { redirect } from "next/navigation";
import { ROUTES } from "@/src/constants/routes";

// Hồ sơ bác sĩ được quản lý chung ở trang Nhân sự (lọc theo vai trò Bác sĩ)
export default function AdminDoctorsPage() {
  redirect(ROUTES.ADMIN.USERS);
}
