// Turn lifecycle + streaming cursor
export function createTurn(item, {live = true} = {}) {
  item.classList.add("turn");
  if (live) item.classList.add("live");
}

export function finishTurn(item, {state, text}, {steps = 0} = {}) {
  const body = item.querySelector(".message-body");
  if (body) body.classList.remove("streaming", "is-draft");
  item.classList.remove("live");
}