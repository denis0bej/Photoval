import {
  FaceIdIcon,
  ImageUploadIcon,
  PaintBrush04Icon,
  Share08Icon,
  SquareLock02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import { motion, MotionConfig } from "motion/react";
import { Link } from "react-router-dom";

const SIGNUP = "/organizer/signup";
const LOGIN = "/organizer/login";

const cta =
  "bg-festival inline-flex min-h-12 items-center justify-center rounded-2xl px-6 font-semibold text-white shadow-lg shadow-[#8a2be2]/25 transition active:scale-[0.98]";

const STEPS = [
  { title: "Create your festival", text: "Sign up, add your dates and logo, and get a join code and QR to put on screens, wristbands and posters." },
  { title: "Make it look like yours", text: "Upload your music, stickers and border. Every video made at your festival picks them up." },
  { title: "Let the crowd do the rest", text: "People scan, upload, find themselves and share their own story videos." },
];

const FEATURES: { icon: IconSvgElement; title: string; text: string }[] = [
  {
    icon: ImageUploadIcon,
    title: "Your crowd is your camera crew",
    text: "Attendees upload photos and short clips from before, during and after the festival. Nothing to install: they scan your QR, create a quick account and start sharing.",
  },
  {
    icon: PaintBrush04Icon,
    title: "Branded your way",
    text: "Videos take their colours from your logo. Add your own stickers, a border frame and licensed or royalty-free music tracks.",
  },
  {
    icon: Share08Icon,
    title: "Promotion your audience makes for you",
    text: "Beat-synced vertical stories, hype edits and collages are generated automatically, carry your festival's look and are ready to share. Every post puts your festival in front of their friends. You also get a festival-wide recap.",
  },
  {
    icon: FaceIdIcon,
    title: "“Find me” in every photo",
    text: "A quick face scan finds the public photos someone appears in. It only runs with their consent, and the selfie is never stored on the server.",
  },
  {
    icon: SquareLock02Icon,
    title: "Private stays private",
    text: "Anyone can mark an upload private. It is kept out of the gallery, face search and recap, and only its uploader can still use it in their own story.",
  },
];

/** CSS-only mock-up of a generated story video: no stock photos. */
function PhoneMock() {
  return (
    <div
      aria-hidden="true"
      className="mx-auto w-56 rounded-[2.5rem] border border-line bg-ink-2 p-2.5 shadow-2xl shadow-[#8a2be2]/25 sm:w-64"
    >
      <div className="relative aspect-[9/16] overflow-hidden rounded-[2rem] border-4 border-[#8a2be2]/70 bg-gradient-to-b from-[#321761] via-[#20115d] to-[#75380e]">
        <div className="absolute inset-x-4 top-12 grid grid-cols-2 gap-2">
          {["from-[#ffa500]/70", "from-[#e0338a]/60", "from-[#8a2be2]/70", "from-[#38bdf8]/50"].map((tone) => (
            <div key={tone} className={`aspect-[3/4] rounded-xl bg-gradient-to-br ${tone} to-white/5`} />
          ))}
        </div>
        <span className="absolute left-3 top-4 -rotate-6 rounded-md bg-white px-2 py-0.5 text-[11px] font-black text-ink">
          DAY 2
        </span>
        <span className="bg-festival absolute right-3 top-24 rotate-6 rounded-full px-2.5 py-1 text-[11px] font-bold">
          #YourFest
        </span>
        <div className="absolute inset-x-3 bottom-4 rounded-xl bg-black/50 px-3 py-2 backdrop-blur">
          <div className="text-xs font-bold">YOUR FESTIVAL · DAY 2</div>
          <div className="mt-1.5 flex h-5 items-end gap-0.5">
            {[5, 12, 8, 18, 10, 20, 7, 14, 9, 17, 6, 13, 19, 8, 11, 16].map((h, i) => (
              <div key={i} className="flex-1 rounded-full bg-white/70" style={{ height: h }} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

export default function Landing() {
  return (
    <MotionConfig reducedMotion="user">
      <div className="pt-safe mx-auto max-w-6xl px-5 pb-12 sm:px-8">
        <header className="flex items-center justify-between gap-3 py-2">
          <div className="flex items-center gap-2.5 text-lg font-black">
            <img src="/icon.svg" alt="" className="size-9 rounded-[10px]" />
            <span className="text-festival">Photoval</span>
          </div>
          <Link to={LOGIN} className="inline-flex min-h-11 items-center px-2 text-sm font-semibold">
            Organizer log in
          </Link>
        </header>

        <section className="grid items-center gap-10 py-10 lg:grid-cols-[1.3fr_1fr] lg:py-20">
          <div>
            <h1 className="text-balance text-4xl font-black tracking-tight sm:text-5xl lg:text-6xl">
              Your festival, told by <span className="text-festival">everyone who was there.</span>
            </h1>
            <p className="mt-5 max-w-xl text-lg text-muted">
              Collect the crowd&apos;s photos and clips in one place, and turn them into branded videos your audience
              wants to post.
            </p>
            <div className="mt-8 flex flex-col gap-3 sm:flex-row">
              <Link to={SIGNUP} className={cta}>
                List your festival
              </Link>
              <Link
                to={LOGIN}
                className="inline-flex min-h-12 items-center justify-center rounded-2xl border border-line bg-ink-3 px-6 font-semibold"
              >
                Log in
              </Link>
            </div>
            <p className="mt-4 text-sm text-muted">Free to use.</p>
          </div>
          <PhoneMock />
        </section>

        <section className="py-10">
          <h2 className="text-2xl font-black tracking-tight sm:text-3xl">How it works</h2>
          <ol className="mt-6 grid gap-4 md:grid-cols-3">
            {STEPS.map((s, i) => (
              <li key={s.title} className="rounded-3xl border border-line bg-ink-2 p-5">
                <span className="bg-festival flex size-9 items-center justify-center rounded-full font-black">
                  {i + 1}
                </span>
                <h3 className="mt-4 font-bold">{s.title}</h3>
                <p className="mt-2 text-sm text-muted">{s.text}</p>
              </li>
            ))}
          </ol>
        </section>

        <section className="py-10">
          <h2 className="text-2xl font-black tracking-tight sm:text-3xl">What your festival gets</h2>
          <div className="mt-6 grid gap-4 md:grid-cols-6">
            {FEATURES.map((f, i) => (
              <motion.article
                key={f.title}
                initial={{ opacity: 0, y: 24 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true, margin: "-40px" }}
                transition={{ duration: 0.35 }}
                // three cards on the first row, two wider ones on the second
                className={`rounded-3xl border border-line bg-ink-2 p-6 ${i < 3 ? "md:col-span-2" : "md:col-span-3"}`}
              >
                <HugeiconsIcon icon={f.icon} size={28} className="text-accent" />
                <h3 className="mt-4 text-lg font-bold">{f.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-muted">{f.text}</p>
              </motion.article>
            ))}
          </div>
        </section>

        <section className="my-10 flex flex-col items-center gap-5 rounded-[2rem] border border-line bg-ink-2 px-6 py-12 text-center">
          <h2 className="text-2xl font-black tracking-tight sm:text-3xl">Put your festival on Photoval</h2>
          <p className="max-w-md text-muted">Create an organizer account and your join QR is minutes away.</p>
          <Link to={SIGNUP} className={cta}>
            List your festival
          </Link>
          <Link to="/" className="inline-flex min-h-11 items-center text-sm text-muted underline">
            Going to a festival? Join with your code
          </Link>
        </section>
      </div>
    </MotionConfig>
  );
}
