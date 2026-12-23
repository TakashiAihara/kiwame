import bookOpenSvg from "lucide-static/icons/book-open.svg" with { type: "text" };
import gitForkSvg from "lucide-static/icons/git-fork.svg" with { type: "text" };
import wrenchSvg from "lucide-static/icons/wrench.svg" with { type: "text" };
import arrowDownWideNarrowSvg from "lucide-static/icons/arrow-down-wide-narrow.svg" with { type: "text" };
import radarSvg from "lucide-static/icons/radar.svg" with { type: "text" };
import arrowLeftSvg from "lucide-static/icons/arrow-left.svg" with { type: "text" };
import calendarDaysSvg from "lucide-static/icons/calendar-days.svg" with { type: "text" };
import inboxSvg from "lucide-static/icons/inbox.svg" with { type: "text" };
import botSvg from "lucide-static/icons/bot.svg" with { type: "text" };
import checkSvg from "lucide-static/icons/check.svg" with { type: "text" };
import chevronLeftSvg from "lucide-static/icons/chevron-left.svg" with { type: "text" };
import chevronRightSvg from "lucide-static/icons/chevron-right.svg" with { type: "text" };
import chevronsLeftSvg from "lucide-static/icons/chevrons-left.svg" with { type: "text" };
import circleQuestionMarkSvg from "lucide-static/icons/circle-question-mark.svg" with { type: "text" };
import clockSvg from "lucide-static/icons/clock.svg" with { type: "text" };
import eyeSvg from "lucide-static/icons/eye.svg" with { type: "text" };
import fileTextSvg from "lucide-static/icons/file-text.svg" with { type: "text" };
import flaskConicalSvg from "lucide-static/icons/flask-conical.svg" with { type: "text" };
import funnelSvg from "lucide-static/icons/funnel.svg" with { type: "text" };
import infoSvg from "lucide-static/icons/info.svg" with { type: "text" };
import keyboardSvg from "lucide-static/icons/keyboard.svg" with { type: "text" };
import layersSvg from "lucide-static/icons/layers.svg" with { type: "text" };
import lightbulbSvg from "lucide-static/icons/lightbulb.svg" with { type: "text" };
import linkSvg from "lucide-static/icons/link.svg" with { type: "text" };
import listTodoSvg from "lucide-static/icons/list-todo.svg" with { type: "text" };
import mailSvg from "lucide-static/icons/mail.svg" with { type: "text" };
import mailOpenSvg from "lucide-static/icons/mail-open.svg" with { type: "text" };
import messageCircleSvg from "lucide-static/icons/message-circle.svg" with { type: "text" };
import moonSvg from "lucide-static/icons/moon.svg" with { type: "text" };
import newspaperSvg from "lucide-static/icons/newspaper.svg" with { type: "text" };
import plusSvg from "lucide-static/icons/plus.svg" with { type: "text" };
import searchSvg from "lucide-static/icons/search.svg" with { type: "text" };
import sendSvg from "lucide-static/icons/send.svg" with { type: "text" };
import shieldAlertSvg from "lucide-static/icons/shield-alert.svg" with { type: "text" };
import starSvg from "lucide-static/icons/star.svg" with { type: "text" };
import sunSvg from "lucide-static/icons/sun.svg" with { type: "text" };
import targetSvg from "lucide-static/icons/target.svg" with { type: "text" };
import triangleAlertSvg from "lucide-static/icons/triangle-alert.svg" with { type: "text" };
import userSvg from "lucide-static/icons/user.svg" with { type: "text" };
import xSvg from "lucide-static/icons/x.svg" with { type: "text" };

const ICONS = {
  "book-open": bookOpenSvg,
  "git-fork": gitForkSvg,
  wrench: wrenchSvg,
  "calendar-days": calendarDaysSvg,
  inbox: inboxSvg,
  "arrow-down-wide-narrow": arrowDownWideNarrowSvg,
  radar: radarSvg,
  "arrow-left": arrowLeftSvg,
  bot: botSvg,
  check: checkSvg,
  "chevron-left": chevronLeftSvg,
  "chevron-right": chevronRightSvg,
  "chevrons-left": chevronsLeftSvg,
  "circle-question-mark": circleQuestionMarkSvg,
  clock: clockSvg,
  eye: eyeSvg,
  "file-text": fileTextSvg,
  "flask-conical": flaskConicalSvg,
  funnel: funnelSvg,
  info: infoSvg,
  keyboard: keyboardSvg,
  layers: layersSvg,
  lightbulb: lightbulbSvg,
  link: linkSvg,
  "list-todo": listTodoSvg,
  mail: mailSvg,
  "mail-open": mailOpenSvg,
  "message-circle": messageCircleSvg,
  moon: moonSvg,
  newspaper: newspaperSvg,
  plus: plusSvg,
  search: searchSvg,
  send: sendSvg,
  "shield-alert": shieldAlertSvg,
  star: starSvg,
  sun: sunSvg,
  target: targetSvg,
  "triangle-alert": triangleAlertSvg,
  user: userSvg,
  x: xSvg,
};
export type IconName = keyof typeof ICONS;

// One hidden sprite per page; every icon() below only points into it.
export const ICON_SPRITE = `<svg hidden>${Object.entries(ICONS)
  .map(
    ([name, svg]) =>
      `<symbol id="i-${name}" viewBox="0 0 24 24">${svg.slice(svg.indexOf(">", svg.indexOf("<svg")) + 1, svg.lastIndexOf("</svg>")).trim()}</symbol>`,
  )
  .join("")}</svg>`;

// Decorative by default: the control or text around it carries the name.
export function icon(name: IconName, cls = ""): string {
  return `<svg class="icon${cls ? ` ${cls}` : ""}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
}
