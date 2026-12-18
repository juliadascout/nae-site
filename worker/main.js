/* The Worker as Cloudflare loads it.

   Everything a browser reaches is index.js, exactly as before. This adds
   Booking: the methods the apps' Worker (nae-inc worker/students.js) calls
   over a service binding to answer requests, move, cancel and staff course
   sessions (booking-admin.js). The same pattern as Notify in nae-inc.

   A named entrypoint is not on the internet. Only a Worker on this account
   with a binding to it can call these methods; there is no address anybody
   could post to. The apps check who is asking before they call, and pass an
   instructor's scope, which these methods enforce again.

   It is its own file because "cloudflare:workers" exists only inside
   Cloudflare's runtime. The tests import index.js and booking-admin.js. */

import { WorkerEntrypoint } from "cloudflare:workers";
import worker from "./index.js";
import prices from "./prices.json";
import bookingConfig from "./booking-config.json";
import * as staff from "./booking-admin.js";
import { withInstructors } from "./booking-admin.js";
import classes from "./classes.json";
import * as workshops from "./workshops.js";
import { withRetry } from "./retry.js";

/* read: the call only reads (or makes missing tables), so a passing D1 error
   is tried again (retry.js). Calls that change a booking are never retried. */
const run = async (self, fn, args, { read = false } = {}) => {
  try {
    const { instructors, ...rest } = args || {};
    const go = () => fn({ env: self.env, config: withInstructors(bookingConfig, instructors), catalogue: prices, classes, ctx: self.ctx }, rest);
    return await (read ? withRetry(go) : go());
  } catch (e) {
    console.error("booking (apps):", e && e.message);
    return { error: e && e.status ? e.message : "Booking did not go through", status: (e && e.status) || 500 };
  }
};

export class Booking extends WorkerEntrypoint {
  catalogue(args) { return run(this, staff.catalogue, args, { read: true }); }
  forStudent(args) { return run(this, staff.forStudent, args, { read: true }); }
  queue(args) { return run(this, staff.queue, args, { read: true }); }
  slots(args) { return run(this, staff.slots, args, { read: true }); }
  approve(args) { return run(this, staff.approve, args); }
  rebook(args) { return run(this, staff.rebook, args); }
  cancel(args) { return run(this, staff.cancel, args); }
  assign(args) { return run(this, staff.assign, args); }
  decline(args) { return run(this, staff.decline, args); }
  bid(args) { return run(this, staff.bid, args); }
  withdrawBid(args) { return run(this, staff.withdrawBid, args); }
  approveBid(args) { return run(this, staff.approveBid, args); }
  /* Prescheduled workshops (workshops.js): the apps' Calendar lists them, and
     administrators and staff add, change, hide or remove them. */
  workshops(args) { return run(this, workshops.listWorkshops, args, { read: true }); }
  saveWorkshop(args) { return run(this, workshops.saveWorkshop, args); }
  removeWorkshop(args) { return run(this, workshops.removeWorkshop, args); }
  /* The 2-student minimum (Julia, 14 Dec 2026): what admin and sales choose
     for a workshop the daily check flagged. */
  runAnyway(args) { return run(this, workshops.setRunAnyway, args); }
  combineWorkshop(args) { return run(this, workshops.combineWorkshop, args); }
  cancelWorkshop(args) { return run(this, workshops.cancelWorkshop, args); }
}

export default worker;
