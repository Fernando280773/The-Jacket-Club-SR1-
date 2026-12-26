import type { Metadata } from "next";
import Link from "next/link";
import { LegalPage } from "@/components/LegalPage";

export const metadata: Metadata = { title: "Cookies · The Jacket Club SR1" };

export default function CookiesPage() {
  return (
    <LegalPage
      title="Cookies and storage"
      intro={<p>We store what the website needs to work. We only count visits if you say yes, and we don&apos;t use advertising cookies.</p>}
    >
      <h2>What we store on your device</h2>
      <ul>
        <li>
          <strong>Your basket</strong>: the items you&apos;ve chosen, how you want your order (collect, table, delivery) and, for delivery, the address you picked, so your basket is
          still there if you leave the page.
        </li>
        <li>
          <strong>Your last order</strong>: its number and private tracking link, so the menu can show &ldquo;Your order&rdquo; and its progress.
        </li>
        <li>
          <strong>Your account sign-in</strong>: only if you sign in to your account, to keep you signed in on this device until you sign out.
        </li>
        <li>
          <strong>Staff sign-in</strong>: only on our kitchen, admin and driver screens, to keep staff signed in.
        </li>
      </ul>
      <p>
        If you use the sign-in form, Cloudflare&apos;s security check may set its own strictly necessary cookie to tell people from robots.
      </p>
      <p>
        The items above are kept in your browser&apos;s storage, are strictly necessary for the services you ask for, and are never used to track you. Under UK law (PECR) they don&apos;t
        need your consent. You can clear them at any time in your browser settings; your basket will be emptied.
      </p>

      <h2>Counting visits (only if you accept)</h2>
      <p>
        If you press Accept, we use PostHog to see which pages people visit, what goes into baskets and whether orders and bookings are finished, so we can improve the site. PostHog
        keeps a random visitor number and visit details in your browser&apos;s storage, and receives the page address, your device and browser type, your IP address and the website
        you came from. We never send it your name, phone number, email, address or order number. It isn&apos;t used on your account, order tracking or booking pages.
      </p>
      <p>If you press Reject, none of this is stored or sent. When this is in use, you can change your mind with &ldquo;Cookie settings&rdquo; at the bottom of the page.</p>

      <h2>Payment pages</h2>
      <p>
        When you pay, you go to Stripe&apos;s secure payment page, which uses its own cookies for security and fraud prevention. See Stripe&apos;s cookie policy at stripe.com.
      </p>

      <h2>Changes</h2>
      <p>
        If we ever add marketing cookies or another analytics tool, we&apos;ll ask for your permission first and update this page. More about your information is in our{" "}
        <Link href="/privacy">privacy policy</Link>.
      </p>
    </LegalPage>
  );
}
