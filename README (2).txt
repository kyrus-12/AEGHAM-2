FORCE, MOTION AND ENERGY - RENDER WEB SERVICE VERSION
=====================================================
A small Node.js server that serves the lessons, keeps the PINs, and keeps your teacher
password PRIVATE. No packages to install.

FILES (keep this folder layout in your GitHub repository):
  server.js            the server
  package.json         tells Render how to start it
  class-config.js      YOUR CLASS: students, locks, extra questions   <- the file you edit
  render.yaml          optional shortcut (Blueprint)
  public/index.html    the lessons + login + Teacher Panel
  public/sw.js, manifest.json, icon-192.png, icon-512.png
  README.txt           this guide
(students cannot download server.js, class-config.js or package.json - only the public/ folder is shared)

HOW IT WORKS
  1. Student: STUDENT > type name > tap their name > Request PIN.
  2. Teacher Panel shows the student as "Requested" (yellow row).
  3. Teacher taps GIVE PIN. The PIN appears on the student's screen by itself (a few seconds).
  4. The student types the PIN and is in. Their name shows at the top.
  - A PIN you gave stays the SAME all day. Late students tap Request PIN and see the same PIN.
    Tapping Give PIN again never changes it.
  - PINs change every day at midnight (Philippine time). Students request a new one each day.
  - TAKE BACK logs that student out and makes their PIN different next time.
  - Give PIN works per student, or for ONE chosen section. "All sections" is not allowed, so
    other sections stay closed until you open them.
  - The teacher side never opens by itself: type the teacher password in each new browser/tab.

STEP 1 - PUT THE FILES ON GITHUB
  Make a GitHub repository (Private is fine) and upload everything in this folder,
  keeping public/ as a folder.

STEP 2 - CREATE THE WEB SERVICE ON RENDER  (not a Static Site)
  Render Dashboard > New + > Web Service > connect your GitHub repository, then:
    Name:           fme-class   (any name; it becomes your address)
    Region:         Singapore (closest to the Philippines)
    Branch:         main
    Runtime:        Node
    Build Command:  npm install
    Start Command:  npm start
    Instance Type:  Free
  Open "Environment Variables" and add:
    TEACHER_PASSWORD   = the password you want for the teacher side (long and secret)
    PIN_SECRET         = any long random text, for example 40 random letters and numbers
                         (this keeps PINs the same all day even if the server restarts)
  Press Create Web Service. Wait for "Live". Your address is https://YOUR-NAME.onrender.com
  (Your old Static Site cannot be turned into a Web Service. Just create this new one; when it
   works you can delete the old Static Site.)
  Shortcut: instead of typing the settings, you can use New + > Blueprint, which reads render.yaml.

STEP 3 - TEST
  Open the address on your laptop > TEACHER > your password. Open it on a phone > STUDENT.

CHANGING THINGS LATER
  - Enroll / remove students, locks, extra questions: edit class-config.js on GitHub and commit.
    Render redeploys by itself in a few minutes. Instructions are inside the file.
  - Change the teacher password: Render > your service > Environment > TEACHER_PASSWORD > Save.
  - After you change public/ files, change the number in public/sw.js (fme-app-v4 -> v5 ...).

FREE PLAN: WHAT TO EXPECT (this is how Render's free plan works)
  - After 15 minutes with nobody using the site it goes to sleep. The next visit needs about one
    minute to wake up (the page may show Render's loading screen). Tip: open the site a minute
    before class starts. While students are using it, it stays awake.
  - Render may restart a free service at any time, and the server forgets its list of
    "PIN given / requested" when it sleeps or restarts. Nothing breaks:
      * PINs are worked out from your PIN_SECRET + the date, so a student's PIN is the SAME after a restart.
      * Students who are already logged in stay logged in.
      * You may need to tap Give PIN again for students who had not logged in yet. Same PIN.
  - A paid always-on plan removes the sleeping.

SECURITY NOTES
  - The teacher password, the PIN secret and the full class list stay on the server. Students only
    see the names that match what they type (not the whole list), and their own locks/questions.
  - Wrong PINs lock that student for 1 minute after 5 tries. Wrong teacher password does the same.
  - It is still a school-level lock: please use a long TEACHER_PASSWORD and do not share it.
  - Worksheet download password is 1234 (search WS_PASS in public/index.html to change it).
