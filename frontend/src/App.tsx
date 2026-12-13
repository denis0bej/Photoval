import { Navigate, Outlet, Route, Routes } from "react-router-dom";
import Aurora from "./components/Aurora";
import { BottomNav } from "./components/BottomNav";
import { LikeSparkOverlay } from "./components/LikeSparkOverlay";
import { Spinner } from "./components/Ui";
import { useOfflineSync } from "./hooks/useOfflineSync";
import { useSession } from "./hooks/useSession";
import Admin from "./pages/Admin";
import FindMe from "./pages/FindMe";
import Gallery from "./pages/Gallery";
import Join from "./pages/Join";
import Landing from "./pages/Landing";
import Me from "./pages/Me";
import OrganizerAuth from "./pages/OrganizerAuth";
import Story from "./pages/Story";
import Upload from "./pages/Upload";
import Viewer from "./pages/Viewer";
import Wrapped from "./pages/Wrapped";

function RequireSession() {
  const { session, ready } = useSession();
  if (!ready)
    return (
      <div className="flex min-h-dvh items-center justify-center">
        <Spinner />
      </div>
    );
  return session ? <Outlet /> : <Join />;
}

function WithNav() {
  useOfflineSync({ autoSync: true });
  return (
    <div className="min-h-dvh pb-28">
      <Outlet />
      <BottomNav />
    </div>
  );
}

export default function App() {
  return (
    <div className="relative min-h-dvh isolate">
      <LikeSparkOverlay />
      <div className="pointer-events-none fixed inset-0 -z-10 overflow-hidden" aria-hidden="true">
        <div className="relative h-[600px] w-full">
          <Aurora
            colorStops={["#75380e", "#321761", "#20115d"]}
            amplitude={1}
            blend={0.5}
            height={0.45}
            speed={1}
            glow={0.6}
            scale={1}
            brightness={1}
            layers={1}
            direction="top"
            opacity={1}
            mouseInteraction
            intro
            lightMode={false}
          />
        </div>
      </div>
      <Routes>
        <Route path="/f/:code" element={<JoinOrHome />} />
        <Route path="/landing" element={<Landing />} />
        <Route path="/admin" element={<Admin />} />
        <Route path="/organizer/login" element={<OrganizerAuth key="login" mode="login" />} />
        <Route path="/organizer/signup" element={<OrganizerAuth key="signup" mode="signup" />} />
        <Route element={<RequireSession />}>
          <Route element={<WithNav />}>
            <Route path="/" element={<Gallery />} />
            <Route path="/find" element={<FindMe />} />
            <Route path="/upload" element={<Upload />} />
            <Route path="/story" element={<Story />} />
            <Route path="/me" element={<Me />} />
          </Route>
          <Route path="/m/:id" element={<Viewer />} />
          <Route path="/wrapped" element={<Wrapped />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </div>
  );
}

/** QR deep link: if already joined to this festival go home, otherwise show the join form. */
function JoinOrHome() {
  const { session } = useSession();
  const code = location.pathname.split("/").pop()?.toUpperCase();
  if (session && session.festival.code === code) return <Navigate to="/" replace />;
  return <Join />;
}
