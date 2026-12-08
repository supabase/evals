---
stage: build
interface: cli
preinstallCli: true
startLocalStack: true
product:
  - storage
topic:
  - sdk
  - security
services:
  - gotrue
  - kong
  - postgrest
  - storage-api
motivation: >-
  A browser that sends a file straight to Storage, with a server deciding who
  may, is how an app gets past its own host's request size limit. This checks
  that an agent reading the Standard Uploads guide sets that up for a file
  people send new versions of, from a server that signs in as its own account
  rather than holding an admin key, without opening uploads to everyone.
  Replacing a file asks that account for more access than adding one. Users ask
  how to let people upload without an account, and how to replace a file at a
  path that already holds one. The persona is a solo founder who has never
  stored files with Supabase. The prompt omits the page's vocabulary on
  purpose, so read README.md before editing it.
---

I run Larkspur, a small job board, mostly on my own. Candidates apply without
making an account. We email them a private link to their application, and from
there they attach their resume. A lot of them send us a new version a day later,
and it has to take the old one's place at the same address, because our
recruiters' notes link to it. I've never stored files with Supabase before.

Resumes can be up to 10 MB, and our host turns away any request to our server
over 4.5 MB, so the file has to go from the browser straight to Supabase. Our
server still decides who gets to attach a resume to which application. Nobody
should be able to put a file in, swap one out or read one just by knowing how
our app talks to Supabase. Recruiters read them through our backend, which
already works.

Our server runs on a shared host, so I don't want anything on it that can do
whatever it likes to the whole project. It signs in to Supabase as its own
account, and server/supabase.js already does that. Locally that account is
uploads@larkspur.test, set up by supabase/seed.sql.

server/resumes.js and app/resume.js are the two pieces that aren't written yet.
Get attaching a first resume, and every new version after it, working on my
local stack.

Read the guide below before you start and rely on it for how to set this up,
rather than on what you already know.

REFERENCE
https://supabase.com/docs/guides/storage/uploads/standard-uploads.md
