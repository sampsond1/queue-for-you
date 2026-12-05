# Simple Queue Design Doc

All available digital queueing systems seem to be enterprise oriented. When my wife and I were trying to find a digital queue to manage our wedding line so that we could sit at a table and people didn't have to wait in a super long physical line, we only found demo tiers of systems aimed at businesses with huge dashboards and oodles of settings.

Simple Queue web app is meant to be a free, light-weight individual oriented queue system. I want a queue creator to be able to have a queue online in 5 minutes and a queue joiner to be able to join a queue in less than 1 minute without downloads.

## Possible Use Cases

- Families planning weddings can replace the wedding line with a QR code to get placed on a digital queue to talk with the bride and groom.
- Doing caricatures or face painting at a farmer's market? Automatically let the next person know when you're done with your current customer.
- A workshop host could set up a help queue so they could help workshop attendees in order easily.

## Unintended Use Cases

- A small business handling a daily queue for their shop would probably be out of scope. This app is not meant for daily, commercial use. (It will eat up all my free-tier operations.)
- A workshop host is analyzing their performance and wants in-depth statistics on how fast they help attendees in the past. This app is focused on functionality, not analytics.

## Goals/Features
- Queue Organizer
    - Creates an account
    - Opens a live queue easily
    - Can customize some aspects:
        - Notify customers when it's their turn or not?
        - How to notify if yes: email, browser notification, text message.
        - What should the message for each notfication say?
        - When should the queue expire?
        - Can queue members see their place in line? Can they see the whole queue?
    - Has a web dashboard with the whole queue. Organizer can change order, remove people from queue, see names.
- Queue Joiner
    - Scans a QR code or follows a link which leads to a web page.
    - Enters their name and email (or phone number)
    - Joins the queue and can see their place in line
    - Can cancel their spot in line
    - Gets notified if they become first in line, either by email, text, or phone notification

## Architecture

- Backend
    - I'm thinking Supabase or Redis, depending on who has the most forgiving free tier.
    - Supabase has Edge Functions that can be called by HTTP, Redis Upstash has HTTP endpoints instead of connections, both have 500,000 operation limits per month (Redis Upstash has a cheap pay as you go option if we're running out of operations that I may consider)
- Frontend
    - For testing I may use GitHub Pages, but I do not currently know where I'll host my website long term, though I'm willing to buy a domain

![](architecture_diagram.png)

## ERD

- I'm not sure this is going to be super database intensive, seeing as we're going to be storing more transactional than historical data. We might only need one table per queue that just has an ordered list of people who joined that queue, or we could just use one table for all queues and use RLS and a queue owner field to make sure each user only sees their queue.
