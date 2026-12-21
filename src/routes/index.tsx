import { createFileRoute } from "@tanstack/react-router";
import { FlyoverApp } from "@/components/flyover-app";

export const Route = createFileRoute("/")({ component: Home });

function Home() {
  return <FlyoverApp />;
}
