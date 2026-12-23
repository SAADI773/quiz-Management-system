# Quiz Competition

A two-team general knowledge quiz website. The admin creates a quiz and gets a join code. Two teams join with that code, answer 50 questions across five rounds, and submit. The admin sees both scores and every answer, marked against the answer key.

No database, no build step, no dependencies. Just Node.js.

## Features

- **Join by code.** The admin gets a 6-character code. Exactly two teams can join with it.
- **Admin-controlled start.** The quiz begins for both teams at the same moment, when the admin presses Start.
- **50 questions in 5 rounds.** World General Knowledge, Science and Technology, Pakistan General Knowledge, History and Literature, and Sports, Organisations and Miscellaneous.
- **Autosave.** Answers save while teams type, so a page refresh loses nothing.
- **Optional timer.** Set a time limit per quiz. Answers submit automatically when time runs out.
- **Automatic marking.** Typed answers are checked against the answer key, ignoring capitals, punctuation and a leading "the".
- **Admin scoreboard.** Scores out of 50, the winner, round-by-round totals, and every answer next to the correct one.
- **Manual override.** The admin can click any mark to change it, for example for a correct answer spelled in an unexpected way.
- **Answers stay private.** The server never sends the answer key to teams, and teams never see their marks.
- **Works on phones.** The team screens are built for small screens.

## Quick start

Requires [Node.js](https://nodejs.org) 18 or newer.

```bash
git clone <your-repo-url>
cd quiz-competition
node server.js
```

Open <http://localhost:3000>.

Admin page: <http://localhost:3000/#admin>. The default password is `admin123`.

### Set your own admin password

```bash
# Mac / Linux
ADMIN_PASSWORD=yourpassword node server.js

# Windows (Command Prompt)
set ADMIN_PASSWORD=yourpassword && node server.js
```

### Run it in a room on the same Wi-Fi

Start the server on the admin's laptop and find its local IP address, for example `192.168.1.20`. Each team opens `http://192.168.1.20:3000` on their own device and enters the code.

## How a competition runs

1. The admin opens `/#admin`, signs in, and chooses **Create quiz and get code**. The time limit is in minutes, and 0 means no limit.
2. Each team opens the home page, enters the code and picks a team name.
3. When both teams have joined, the admin presses **Start quiz**.
4. Teams answer and press **Submit**. If a time limit is set, answers submit automatically when it ends.
5. The admin reviews the scoreboard and the answer tables, and overrides any marks if needed.

The admin can also press **End quiz now** to close a running quiz. Answers saved so far are marked.

## Settings

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | Port the server listens on |
| `ADMIN_PASSWORD` | `admin123` | Password for the admin page |
| `DATA_DIR` | `./data` | Folder where quiz data is saved (`state.json`) |

## Changing the questions

Edit `questions.json`. Each question looks like this:

```json
{
  "q": "Which country is known as the Land of the Rising Sun?",
  "answer": "Japan",
  "accept": ["japan"]
}
```

- `q` is the question text.
- `answer` is what the admin sees as the correct answer.
- `accept` lists the answers that count as correct. An answer is correct if it equals a variant or contains it as whole words.
- Start a variant with `=` to require an exact match. This suits short answers such as `=au`.

To add or remove rounds, edit the `rounds` list. The total score adjusts automatically.

## Project structure

```
quiz-competition/
├── server.js          Server: join codes, teams, marking, admin API
├── questions.json     Questions, correct answers and accepted variants
├── package.json
└── public/
    ├── index.html     Page shell
    ├── app.js         Team and admin screens
    └── style.css      Styles
```

## Deploying online

Any Node.js host works, such as Render, Railway or Fly.io. Use `node server.js` as the start command and set `ADMIN_PASSWORD`. The server reads the `PORT` variable that the host provides.

Quiz data is saved to disk. On hosts with a temporary disk, data is lost when the server restarts, so run the whole competition in one sitting or attach a persistent disk and point `DATA_DIR` at it.

## Good to know

- Data lives on the server, not in the browser, so the admin and both teams can use different devices.
- If a team clears its browser data after joining, it cannot rejoin that quiz. The admin can delete the quiz and create a new code.
- Change the default admin password before running a real event.
