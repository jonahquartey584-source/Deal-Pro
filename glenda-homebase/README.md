# Qp Homebase "Glenda Edition"

A private personal app for Glenda. It runs on a computer at home and opens on
the phone like a normal app. Nothing goes to the internet except Jay's chats
(only if an OpenAI API key is added).

**What's inside**

- **Welcome screen:** "Welcome Glenda", a moving liquid background and two themes: light blue & white (the default) and light pink & white.
- **Home:** today's tasks and chores, calories, Bible time, cycle day and money left this month.
- **Planner:** day view, week schedule, weekly routine, and paste-in schedule import.
- **To-do list:** due dates, priorities and lists.
- **Housework:** a chore list where each chore gets a day (weekly or one-off), the week's chores to tick off, and a full schedule with every task, routine item and chore.
- **Meal planner:** save recipes, scroll through favourites, and pick from them to fill the week. It makes the shopping list (quantities added up) and counts calories per day and per week against a goal.
- **Period tracker:** cycle day, next period and fertile-window predictions, a calendar, and daily flow, mood, symptoms and notes.
- **Budget:** log income and expenses (including monthly repeats), set category budgets, see a 6-month trend, and make savings goals with a suggested plan.
- **Bible:** notes in folders, including folders inside folders, plus search. There's a reading timer with daily, weekly and monthly logs, a daily goal and a streak.
- **Journal:** entries with a mood.
- **Jay:** an assistant that adds tasks, chores, meals, recipes, money and to-dos for you.
- **Settings:** theme, reminders, API key, and backup/restore.

No news and no email.

## Set up on the Mac (once)

1. Install [Node.js](https://nodejs.org) (LTS).
2. Put this folder in your home folder (not Downloads/Desktop/Documents), then in Terminal:

```bash
cd ~/glenda-homebase && bash scripts/install-mac.sh
```

It opens at **http://localhost:4500** and starts by itself every time the Mac logs in.

## Put it on her Samsung

1. Install **Tailscale** on the Mac and on her Samsung (Play Store) and sign in to **the same account** on both (yours).
2. On the Mac:

```bash
bash ~/glenda-homebase/scripts/phone.sh
```

3. Open the address it prints in **Chrome** on her phone, tap **⋮ → Add to Home screen → Install**.

**The MacBook does not need to be on.** After the first open, the whole app
lives on her phone and her data is saved on the phone itself, so it works
anywhere, even offline. Whenever the MacBook is on (and Tailscale is connected
on her phone), the phone backs her data up to it (`data/homebase.json`, plus a
daily copy in `data/backups/`). The Mac only needs to be on to install an update.
It runs on port 4500 and Tailscale port 10000, so it never clashes with Ruby's
Homebase (4400/8443) on the same Mac.

## The moving background

The same liquid-chrome loop as Ruby's pink & white theme (OpenArt, Veo 3.1),
plus a light blue copy recoloured from it. Both are slowed to about 60% speed
(a 22-second loop) with new in-between frames so they stay a smooth 60fps, and
the loop ends crossfade into the start so there's no jump:
`public/media/{blue-light,pink-light}.mp4`, with a still
`.jpg` of each that shows instantly. If the phone is in power saving mode and
blocks video, the still frame stays. It can be turned off in Settings to save
battery.

Made for phones: on a computer it stays phone-width in the middle of the screen.

## Privacy: fingerprint

Settings → **Privacy** → **Turn on fingerprint unlock** (and optionally a backup
passcode). Choose which sections need fingerprint: Journal (on by default),
Period tracker, Budget, Bible. A locked section asks for fingerprint when opened
and locks again as soon as she leaves the app (or after 5 minutes). Locked
sections are hidden on the Home page and from Jay. A fingerprint must be set up in the phone's Settings first.

## Jay

On her phone: Settings → paste an **OpenAI** API key (from platform.openai.com → API keys, with some billing credit) → **Save on this phone**. The model defaults to `gpt-6.1-terra` and can be changed there.
Jay works straight from the phone. Everything else
works without a key.

## Tests

```bash
npm test
```
