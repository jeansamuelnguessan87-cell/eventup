import { Route, Routes } from "react-router";
import { RequireRole, TabBar } from "./components/ui";
import { IosInstallBanner } from "./components/IosInstall";
import Explore from "./pages/Explore";
import EventDetail from "./pages/EventDetail";
import Tickets from "./pages/Tickets";
import { Login, Signup } from "./pages/Auth";
import Profile from "./pages/Profile";
import Organizer from "./pages/Organizer";
import EventForm from "./pages/EventForm";
import Attendees from "./pages/Attendees";
import Admin from "./pages/Admin";
import NotFound from "./pages/NotFound";
import VerifyEmail, { VerifyEmailBanner } from "./pages/VerifyEmail";
import { ForgotPassword, ResetPassword } from "./pages/Password";
import Scan from "./pages/Scan";
import TicketView from "./pages/TicketView";
import Calendar from "./pages/Calendar";
import Ideas from "./pages/Ideas";
import IdeaDetail from "./pages/IdeaDetail";

export default function App() {
  return (
    <>
      <VerifyEmailBanner />
      <Routes>
        <Route path="/" element={<Explore />} />
        <Route path="/events/:id" element={<EventDetail />} />
        <Route path="/t/:code" element={<TicketView />} />
        <Route path="/calendar" element={<Calendar />} />
        <Route path="/ideas" element={<Ideas />} />
        <Route path="/ideas/:id" element={<IdeaDetail />} />
        <Route path="/login" element={<Login />} />
        <Route path="/signup" element={<Signup />} />
        <Route path="/verify-email" element={<VerifyEmail />} />
        <Route path="/forgot-password" element={<ForgotPassword />} />
        <Route path="/reset-password" element={<ResetPassword />} />
        <Route path="/tickets" element={<RequireRole><Tickets /></RequireRole>} />
        <Route path="/profile" element={<RequireRole><Profile /></RequireRole>} />
        <Route path="/organizer" element={<RequireRole roles={["organizer", "admin"]}><Organizer /></RequireRole>} />
        <Route path="/organizer/new" element={<RequireRole roles={["organizer", "admin"]}><EventForm /></RequireRole>} />
        <Route path="/organizer/events/:id/edit" element={<RequireRole roles={["organizer", "admin"]}><EventForm /></RequireRole>} />
        <Route path="/organizer/events/:id" element={<RequireRole roles={["organizer", "admin"]}><Attendees /></RequireRole>} />
        <Route path="/organizer/events/:id/scan" element={<RequireRole roles={["organizer", "admin"]}><Scan /></RequireRole>} />
        <Route path="/admin" element={<RequireRole roles={["admin"]}><Admin /></RequireRole>} />
        <Route path="*" element={<NotFound />} />
      </Routes>
      <IosInstallBanner />
      <TabBar />
    </>
  );
}
