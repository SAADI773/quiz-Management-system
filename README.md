# Quiz Competition

A two-team quiz website. The admin creates a quiz and gets a 6-character code. Two teams join with that code, answer all 50 questions, and submit. The admin sees both scores and every answer, marked against the answer key.

## Run it

You need Node.js 18 or newer. There is nothing to install.

    node server.js

Open http://localhost:3000. For the admin password, set it before starting:

    ADMIN_PASSWORD=yourpassword node server.js          (Mac/Linux)
    set ADMIN_PASSWORD=yourpassword && node server.js   (Windows cmd)

The default password is `admin123`. Change it before real use.

### Running it in a room (same Wi-Fi)

Start the server on the admin's laptop. Find that laptop's local IP address (for example 192.168.1.20). Each team opens `http://192.168.1.20:3000` on their device and enters the code.

### Running it online

Any Node host works (Render, Railway, Fly.io and similar). Start command: `node server.js`. Set `ADMIN_PASSWORD`. The server reads the `PORT` variable that the host sets. Results are saved in `data/state.json`; on hosts with a temporary disk they are lost on restart, so finish the competition in one sitting or attach a persistent disk and set `DATA_DIR` to it.

## How a competition runs

1. Admin opens `/#admin`, signs in, and presses **Create quiz and get code**. Set a time limit in minutes (0 means no limit).
2. Each team enters the code and a team name on the home page. Only two teams can join.
3. When both teams have joined, the admin presses **Start quiz**. The questions appear for both teams at the same moment.
4. Teams type their answers. Answers save automatically, so a refresh loses nothing. Teams press **Submit**, or the quiz submits itself when time runs out.
5. The admin sees each team's score, the winner, and a table of every answer by round. Teams never see marks.

## Marking

Answers are typed, so the server compares them to the key in `questions.json` and ignores capital letters, punctuation and a leading "the". "antarctica" counts for "Antarctic Desert". The admin can click any ✓ or ✗ in the results table to override it, which is useful for a correct answer spelled in an unexpected way.

## Changing the questions

Edit `questions.json`. Each question has:

- `q`: the question text
- `answer`: the answer shown to the admin
- `accept`: accepted variants. An answer is correct if it equals a variant or contains it as whole words. Start a variant with `=` to require an exact match (used for short ones like `=au`).

## Notes

- If a team clears its browser data after joining, it cannot rejoin. The admin can delete that quiz and create a new code.
- The admin can end a running quiz early with **End quiz now**; saved answers are marked.
