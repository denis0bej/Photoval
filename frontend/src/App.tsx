import { Navigate, Outlet, Route, Routes } from "react-router-dom";
import { BottomNav } from "./components/BottomNav";
import { Spinner } from "./components/Ui";
import { useSession } from "./hooks/useSession";
import Admin from "./pages/Admin";
import FindMe from "./pages/FindMe";
import Gallery from "./pages/Gallery";
import Join from "./pages/Join";
import Me from "./pages/Me";
import Story from "./pages/Story";
import Upload from "./pages/Upload";
import Viewer from "./pages/Viewer";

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
  return (
    <div className="min-h-dvh pb-28">
      <Outlet />
      <BottomNav />
    </div>
  );
}

export default function App() {
  return (
    <Routes>
      <Route path="/f/:code" element={<JoinOrHome />} />
      <Route path="/admin" element={<Admin />} />
      <Route element={<RequireSession />}>
        <Route element={<WithNav />}>
          <Route path="/" element={<Gallery />} />
          <Route path="/find" element={<FindMe />} />
          <Route path="/upload" element={<Upload />} />
          <Route path="/story" element={<Story />} />
          <Route path="/me" element={<Me />} />
        </Route>
        <Route path="/m/:id" element={<Viewer />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

/** QR deep link: if already joined to this festival go home, otherwise show the join form. */
function JoinOrHome() {
  const { session } = useSession();
  const code = location.pathname.split("/").pop()?.toUpperCase();
  if (session && session.festival.code === code) return <Navigate to="/" replace />;
  return <Join />;
}
