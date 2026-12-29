import { LandingHeader } from "@/components/landing/header";
import { LandingFooter } from "@/components/landing/footer";
import { PublicHomeContent } from "@/components/landing/public-home";
import { auth } from "@/auth";

export default async function Home() {
  const session = await auth();
  return (
    <div className="mr-public-page">
      <LandingHeader />
      <PublicHomeContent signedIn={!!session?.user} />
      <LandingFooter />
    </div>
  );
}
