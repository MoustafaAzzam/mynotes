import type { Metadata } from "next";

import { ProfileScreen } from "@/components/profile/profile-screen";

export const metadata: Metadata = { title: "Profile" };

/** `/app/profile`: profile and account settings (T131; FR-PROFILE-05). */
export default function ProfilePage() {
  return <ProfileScreen />;
}
