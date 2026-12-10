import { appPath, publicQueueIdFromPath } from './lib/paths'
import PayPalTipButton from './PayPalTipButton'
import './LandingPage.css'

const useCases = ['Wedding', 'Market booth', 'Face painting', 'Caricatures', 'Workshop', 'Classroom', 'Reunion', 'Balloon animals', 'Interviews']
export default function LandingPage() {
  const tipSuccess = new URLSearchParams(window.location.search).get('tip') === 'success'
  const lastQueuePath = window.localStorage.getItem('simple-queue:last-guest-queue-path')
  const hasLastQueue = Boolean(lastQueuePath && publicQueueIdFromPath(lastQueuePath))
  return <main className="landing-page">
    <header className="landing-header">
      <nav className="landing-nav" aria-label="Main navigation">
        <a className="landing-brand" href="#home"><span className="logo-placeholder" aria-label="Logo placeholder">Q</span><span>Queue for You</span></a>
        <div className="landing-links"><a href="#home">Home</a><a href="#features">Features</a><a href="#pricing">Pricing</a><a href="#faq">FAQ</a><a href="#about">About</a><a className="landing-signin" href={appPath}>Sign In</a></div>
      </nav>
    </header>
    <section className="landing-hero" id="home">
      <div className="hero-inner"><span className="landing-kicker">A calmer way to wait</span>
        {hasLastQueue && <a className="hero-button" href={lastQueuePath!}>Return to your queue</a>}
        <h1>Start a queue in five minutes for your:<br /><span className="rotating-use-cases">{useCases.map((useCase, i) => <span key={useCase} style={{ animationDelay: `${i * 2.3}s` }}>{useCase}.</span>)}</span></h1>
        <p className="hero-copy">Queue For You is a free digital queue management platform designed for individuals like you. No complicated sign-ons, pricing plans meant for buisinesses, or free trials that ask for your credit card--if you need a quick, cheap queue for your non-commercial event, I have a Queue For You!</p>
        <a className="hero-button" href={appPath}>Sign In</a>
      </div>
      <div className="hero-art" aria-hidden="true"><div className="ticket ticket-back">YOUR TURN IS COMING</div><div className="ticket"><span>QUEUE FOR YOU</span><strong>You're in line.</strong><i>01 — 04</i></div><span className="art-spark">✳</span></div>
    </section>
    <section className="landing-section how-section"><div className="section-wrap"><span className="landing-kicker">How does it work?</span><div className="steps-grid">
      <article><span>01</span><h2>Create an account in the top right corner.</h2><p>Don't worry, none of your personal information will get shared!</p></article>
      <article><span>02</span><h2>Click on Create Queue to start a queue.</h2></article>
      <article><span>03</span><h2>You're done!</h2><p>Your friends, coworkers, guests, or students can click on the personalized link or scan the QR code to join your queue without any login.</p></article>
    </div></div></section>
    <section className="landing-section features-section" id="features"><div className="section-wrap"><span className="landing-kicker">Features</span><h2 className="section-title">As queue organizer, you can:</h2><ul className="feature-list"><li>Create up to three concurrent queues, each with up to 500 queue joins</li><li>Schedule queues ahead of time so you can create materials with the QR code or link</li><li>See all guests on your queue and manually change their positions or remove them from the queue</li><li>Open a queue for up to 24 hours before it automatically closes</li></ul><h2 className="section-title joiner-title">Your queue joiners will be able to:</h2><ul className="feature-list"><li>Click a link or scan a QR code to join your queue without any login or account</li><li>See their place in line in real time</li><li>Exit and re-enter the queue if they need</li><li>Set up browser notifications, or just wait for their name to be called</li></ul></div></section>
    <section className="landing-section pricing-section" id="pricing"><div className="section-wrap pricing-wrap"><span className="landing-kicker">Pricing</span><h2>FREE.</h2><p>No, really. It's free! I wanted to create a simple, free solution for individuals who need to organize a digital queue without muddling through a service obviously meant for a business. This website uses mostly free architecture at this point while it is still small scale, though there are small expenses that I undertake on my own dime. If you feel so inclined, please leave a tip below!</p>{tipSuccess && <p className="tip-success" role="status">Thank you so much!</p>}<PayPalTipButton /><p>Because it's free, I would politely ask that you keep your usage of this service polite. If you are a business looking for a customer queueing service to use day-in and day-out, there are a lot of better equipped sites with analytics and fine-grained options out there for you. I'm trying to keep costs down so that I can maintain a free service for the average person with a wedding, farmer's market booth, or classroom. Thank you for helping me out!</p></div></section>
    <section className="landing-section faq-section" id="faq"><div className="section-wrap"><span className="landing-kicker">FAQ</span>
      <details><summary>Why are email and text notifications grayed out?</summary><p>It turns out that email and text notifications require more complicated set up and monthly subscriptions to various services. While I would love to add them, I just don't want to commit to something that I can't sustain. If you would like these services, please contact me and let me know you're interested, and consider donating.</p></details>
      <details><summary>What are the limits of use?</summary><p>You can create up to three queues concurrently, and each has up to 500 spots in it to prevent spam. A queue can exist for up to 24 hours before it is closed for you. You can see the people in the queue after it is closed before it is deleted from our database 24 hours after that, or you can delete the queue yourself.</p></details>
      <details><summary>Why are browser notifications not working?</summary><p>More often than not, it's because you're using Apple. iPad and iPhone do not allow browser sites to send push notifications unless the site is downloaded as an app first. Don't worry, all this does is put the bookmark on your home page! It doesn't give the website any more access than opening it in your browser does. Push share in the top right, then Add to Home Page. When you open it from your home screen, you should be able to enable browser notifications.</p></details>
      <details><summary>Something's not working! Can I get help?</summary><p>Yes! If you are getting an error, it's very possible that I hit a limit in one of the backend services I'm using, or I just didn't anticipate a bug. Please contact me below, and I'll try to get back to you shortly!</p></details>
    </div></section>
    <section className="landing-section about-section" id="about"><div className="section-wrap about-wrap"><div className="portrait-placeholder">Picture of me</div><div><span className="landing-kicker">About</span><p>Hello! My name is Daniel Sampson, from Taylorsville, Utah. When my wife and I were married, we wanted to run our wedding greeting line digitally, so guests didn't have to wait in a HUGE line to talk to our family that they didn't even know. We quickly got overwhelmed trying to find an option that would work for us without having to sign up for the free trial of a service obviously meant for a start-up business. When I had the opportunity after we got married, I decided to create what I couldn't find: a free digital queue management service meant for individuals, not businesses.</p><p>Queue For You was created in December 2026 as a class project for Brigham Young University, and is maintained as a service to you. Please consider donating to help keep it afloat! Contact me if you have any questions or need help to fix something.</p><a className="contact-placeholder" href="mailto:daniel.queueforyou@gmail.com">Email me</a></div></div></section>
    <footer className="landing-footer"><a className="landing-brand" href="#home">Queue for You</a><a href={appPath}>Sign In</a></footer>
  </main>
}
