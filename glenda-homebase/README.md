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

## How it runs

Glenda only uses her **Samsung phone**, so this edition needs no computer. It's
a static web app (the `public` folder) hosted free online, so it works with
every computer off.
After the first open the whole app lives on her phone and her data is saved on
the phone itself, so it works anywhere, even offline. Nothing is sent anywhere
except Jay's chats to OpenAI (only if a key is added).

Backups: Settings → **Download backup** saves a file she can keep in Google
Drive or send to herself on WhatsApp. **Restore from file** brings it back on a
new phone.

## Put it on her Samsung

1. Open the app's link in **Chrome** on her phone.
2. Tap **⋮ → Add to Home screen → Install**.
3. Open it from the new icon.

Updates: push changes; her phone picks them up the next time she
opens the app.

## The moving background

Liquid-chrome loops made in OpenArt with Veo 3.1, the same model, prompt and
start-equals-end-frame loop method as Qp Homebase's background, generated in
pink & black, pink & white, green & black and green & white, filmed vertically
for phones and crossfaded so the loop has no seam:
`public/media/{pink-dark,pink-light,green-dark,green-light}.mp4`, with a still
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
