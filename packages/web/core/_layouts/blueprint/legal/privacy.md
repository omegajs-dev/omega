---
layout: frontend/pages/legal/document

meta:
  title: "Privacy Policy - {{ resolved.config.brand.name }}"
  description: "This privacy policy has been compiled to better serve those who are concerned with how their personal information is being used online."
  breadcrumb: "Privacy Policy"

config:
  client:
    exitPopup:
      enabled: false
---

{% capture brand %}**{{ resolved.config.brand.name | omega_liquify }}**{% endcapture %}
{% capture breadcrumb %}{{ resolved.meta.breadcrumb | omega_liquify }}{% endcapture %}

<p class="omega-legal__meta">Effective date: <strong>April 8, 2017</strong></p>

Welcome to [{{ resolved.config.url }}]({{ resolved.config.url }}). This website is owned and operated by {{ brand }} ("{{ brand }}", "we", "us", or "our"){% if resolved.config.company.credit %}, a brand that is a part of our parent company, **{{ resolved.config.company.name }}**.{% else %}.{% endif %} By visiting our website ("the website","our website", "the site", or "our site"), using the {{ brand }} application ("the software", "our software", "the application", "our application", "the app", or "our app"), and/or accessing the information, resources, services, and tools we provide, you acknowledge, understand, and agree to accept and adhere to the following {{ breadcrumb }} as stated in this policy. Our Policy applies to all visitors, users, and others who access the Service ("Users").

All third-party trademarks are the property of their respective owners.

This {{ breadcrumb }} describes how {{ brand }} and our affiliated entities collect, use, process, and share your personally identifiable information. Our {{ breadcrumb }} is designed to provide transparency into our privacy practices and principles, in a format that our users can easily navigate, read, and understand.

We are dedicated to treating your personal information with care and respect. If there is anything that is not clear from this {{ breadcrumb }}, please feel free to contact our support team: [{{ resolved.config.url }}/contact]({{ resolved.config.url }}/contact).

Please note that this {{ breadcrumb }} applies to {{ brand }} and its Services. When using {{ brand }}, you may find links to other websites, apps, and services, or tools that enable you to share information with other websites, apps, and services. {{ brand }} is not responsible for the privacy practices of these other websites, apps, and services, and we recommend that you review the privacy policies of each of these websites, apps, or services before sharing any personal data.

We reserve the right to change the {{ breadcrumb }} from time to time without notice. You acknowledge and agree that it is your responsibility to review the {{ breadcrumb }} periodically to familiarize yourself with any modifications. Your continued use of this site after such modifications will constitute acknowledgment and agreement of the modified {{ breadcrumb }}.

## Information We Collect:
We collect your name, email, and IP, and other various data points about portions of {{ brand }} services that you may use. We use Google Analytics both on the website and in the application to enhance your {{ brand }} experience. We use cookies to collect, track, and monitor data both on the website and in the application. We do this so that we can improve the functionality of our products and ensure the safety, integrity, and fairness of users. You can read our [cookie policy here]({{ resolved.config.url }}/cookies/).

See How Google uses data when you use our partners' sites or apps located at [www.google.com/policies/privacy/partners/](https://www.google.com/policies/privacy/partners/) for more information.

We collect some or all of this information in the following cases:
* You register as a member on this site.
* You fill out our contact form.
* You browse this site.
* You use our app.
* You fill out fields on your profile.

We may collect non-personally identifiable information about you in the course of your interaction with our site. This information may include technical information about the browser or type of device you're using. This information will be used purely for the purposes of analytics and tracking the number of visitors to our site.
{% assign monitor = resolved.config.monitoring.providers.sentry %}{% iftruthy monitor.dsn %}{% if monitor.replaysSessionSampleRate != 0 or monitor.replaysOnErrorSampleRate != 0 %}
On a small share of visits, {{ brand }} records how the page is used, with all text and pictures hidden, to find and mend faults.
{% endif %}{% endiftruthy %}
By voluntarily providing us with Personal Data, you are consenting to our use of it in accordance with this Privacy Policy.

## How We Use Your Information:
Your email is used solely for the purpose of logging into your personal account and making you a registered member of the site and app. We may also send promotional and marketing emails to you.

Google Analytics may track additional information such as IPs which we use for marketing purposes.

We may use your email address to inform you of activity on our site or to send {{ brand }} promotions.

Your IP address is recorded when you perform certain actions on our site. Your IP address is never publicly visible.

In an ongoing effort to better understand and serve the users of the {{ brand }} Services, {{ brand }} often conducts research on its customer demographics, interests, and behavior based on the Personal Data and other information provided to us. This research may be compiled and analyzed on an aggregate basis, and {{ brand }} may share this aggregate data with its affiliates, agents, and business partners. This aggregate information does not identify you personally. {{ brand }} may also disclose aggregated user statistics in order to describe our services to current and prospective business partners, and to other third parties for other lawful purposes.

## How Our Data is Stored and Kept Secure
We are committed to ensuring that any information you provide to us is secure. In order to prevent unauthorized access or disclosure, we have put in place suitable measures and procedures to safeguard and secure the information we collect.

## Sharing of Your Information:
We will not rent or sell your information to third parties outside of {{ brand }} and its affiliates without your consent.
In the event of a change of control, if we sell or otherwise transfer part or the whole of {{ brand }} or our assets to another organization (e.g., in the course of a transaction like a merger, acquisition, bankruptcy, dissolution, liquidation), your information such as name and email address, User Content, and any other information collected through the Service may be among the items sold or transferred. You will continue to own your User Content. The buyer or transferee will have to honor the commitments we have made in this Privacy Policy.

## How We Store Your Information

### Your Choices About Your Information:
Your account information and profile privacy settings can be updated or changed by visiting your account profile at [{{ resolved.config.url }}/account]({{ resolved.config.url }}/account) or by contacting {{ brand }} directly at [{{ resolved.config.url }}/contact]({{ resolved.config.url }}/contact).
- You may request a copy of your personal data by visiting [{{ resolved.config.url }}/account]({{ resolved.config.url }}/dashboard/account#data-request).
- You may request to have your account deleted by visiting your account profile at [{{ resolved.config.url }}/account]({{ resolved.config.url }}/dashboard/account#delete).
- You may request to unsubscribe from emails by clicking the "unsubscribe" link inside the email.
- If you live in Europe, you can also lodge a complaint with your local data protection authority.

## Children’s Privacy:
When it comes to the collection of personal information from children under 13, the Children’s Online Privacy Protection Act (COPPA) puts parents in control. The Federal Trade Commission, the nation’s consumer protection agency, enforces the COPPA Rule, which spells out what operators of websites and online services must do to protect children’s privacy and safety online. We do not specifically market to children under 13.

## SMS Opt-In Policy
By opting in to receive SMS communications from {{ brand }}, you agree to receive marketing text messages, such as promotions and cart reminders, from us. Consent to receive marketing text messages is not a condition of any purchase. Message and data rates may apply, and the frequency of messages may vary. You may unsubscribe from receiving SMS messages at any time by replying “STOP” to any message or by clicking the unsubscribe link provided in our communications. For more information about our privacy practices, please refer to this Privacy Policy or our [Terms of Service]({{ resolved.config.url }}/terms/).

## Request Your Data to Be Removed or Deleted
Under applicable data protection regulations including the General Data Protection Regulation (GDPR) and the California Consumer Privacy Act (CCPA), you have the right to request the deletion of the personal data we hold about you. Once your account is deleted, that is permanent and cannot be undone under any circumstances.

To request deletion, visit your account page here: [{{ resolved.config.url }}/account]({{ resolved.config.url }}/dashboard/account#delete). Please read the following important information before proceeding:

* **What happens when you ask:** This can take up to the longest time the law allows. Until it is done, your account works as before and you can keep it. Then you are signed out of all active sessions, and what we stored for you is deleted. From that moment you can no longer access any services associated with your account.
* **Permanent and irreversible:** Once your account is deleted, what we stored for you is deleted too. This includes your profile information, your content, activity logs, API keys, OAuth2 connections, and referral data. There is no mechanism to recover any data after deletion.
* **What stays:** Records of your payments stay for our books, with the amount, the date and the payment service's number. Your account, address and name are taken out of them. What somebody else still needs stays too, without you in it.
* **Active subscriptions:** You must cancel any paid subscription before deleting your account, a free trial and one whose payment failed included, since deleting the account would not stop the charges. Once it is cancelled, you can ask for the deletion at once: you do not have to wait for the end of the billing period, and any time left on it ends with the account. If you opened a checkout and did not pay, you can ask for the deletion once that checkout has expired.
* **A copy of your data:** Asking us to delete your account cancels a data request that is still open, at once. Keeping your account does not bring it back, and you cannot ask for a new one while your account waits. If you want a copy of your data, wait until it is ready and download it before you delete your account. A copy that is ready can be downloaded until your account goes.
* **Third-party services:** While we will remove your data from our systems, we cannot guarantee the removal of data that has already been shared with or collected by third-party services you may have used in connection with your account. Please refer to the privacy policies of those services for information about their data retention practices.

## Request a Copy of Your Data
Under applicable data protection regulations including the General Data Protection Regulation (GDPR), the California Consumer Privacy Act (CCPA), and other similar legislative frameworks, you may have the right to request a copy of the personal data we hold about you. This is commonly referred to as a Subject Access Request (SAR) or a Data Portability Request.

To submit a data request, visit your account page here: [{{ resolved.config.url }}/account]({{ resolved.config.url }}/dashboard/account#data-request). Please read the following important information before submitting your request:

* **How long it takes:** A job makes the copy by itself. This can take up to the longest time the law allows. We mail you when your copy is ready. The wait gives you time to notice a request that somebody else made.
* **Download only, no email delivery:** For security purposes, your data will **not** be sent via email or any other communication channel. You must return to your account page to download your data once it is ready. We do not consider email to be a sufficiently secure medium for the transmission of personally identifiable information.
* **A data request and the deletion of your account:** Asking us to delete your account cancels a data request that is still open, at once. Keeping your account does not bring it back, and you cannot ask for a new one while your account waits. If you want a copy of your data, wait until it is ready and download it before you delete your account. A copy that is ready can be downloaded until your account goes.
* **Download expiration:** Completed data requests will be available for download for 30 days after processing is complete. After this period, the request will expire and you will need to submit a new request.
* **Request limits:** You are limited to one active data request at a time. After a completed request, there is a 30-day cooldown period before a new request can be submitted.
* **Data format:** Your data will be provided as a downloadable JSON file containing your account information, authentication records, subscription history, activity data, and other personally identifiable information associated with your account.

## Acceptance of This Policy
Use of our site signifies your acceptance of this policy. If you do not accept the policy then please do not use this site. When registering, we will further request your explicit acceptance of the privacy policy.

{{ content | omega_content_format }}

## How to Contact Us:
You can contact us at: [{{ resolved.config.url }}/contact]({{ resolved.config.url }}/contact).
