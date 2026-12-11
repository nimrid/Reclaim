import { Navbar } from "@/components/navbar";
import { ReclaimApp } from "@/components/reclaim-app";

export default function Home() {
  return (
    <div className="min-h-screen bg-background">
      <Navbar />
      <ReclaimApp />
    </div>
  );
}
