// Keep the public holding page independent of the editable starter and its assets.
export const initialBlankKey = "initial_blank_sha";

export const comingSoon = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="theme-color" content="#fff9ec">
  <title>Coming soon · ALOHA</title>
  <style>
    * { box-sizing: border-box }
    body { margin: 0; color: #103c41; background: #fff9ec; font-family: system-ui, sans-serif }
    main {
      position: relative; isolation: isolate; overflow: hidden; min-height: 100vh; min-height: 100svh;
      text-align: center; display: grid; grid-template-rows: minmax(min-content, 52fr) minmax(9rem, 48fr);
      background: radial-gradient(ellipse 60% 55% at 50% 69%, #fff9cc, transparent 80%),
        linear-gradient(#fffdf6, #fff1de 44%, #ffbf95 71%, #ef906d);
    }
    header { padding: 1.8rem 1rem 1rem; align-self: center }
    .brand { display: inline-flex; gap: .62em; align-items: center; font-weight: 750;
      letter-spacing: .18em; font-size: clamp(.85rem, 1.2vw, 1.1rem) }
    .brand svg { width: 1.65em }
    h1 { margin: clamp(1rem, 4vh, 3rem) 0 0; font: 500 clamp(2rem, min(10vw, 17vh), 11rem)/1.05 Georgia, serif;
      letter-spacing: -.045em; text-wrap: balance }
    em { font-weight: 400 }
    .scene { position: absolute; inset: auto 0 0; width: 100%; height: 59%; z-index: -1; background: linear-gradient(transparent 55%, #50b9ae 55%, #0a535f) }
    .sky { position: absolute; inset: 0 0 45%; overflow: hidden }
    .sky::before { content: ""; position: absolute; left: 50%; bottom: 0; transform: translate(-50%, 60%);
      height: min(120%, 39vw); aspect-ratio: 1; border-radius: 50%; background: linear-gradient(#ff6135, #ffb663) }
    .birds { position: absolute; bottom: 61%; left: 57%; width: clamp(3.2rem, 7vw, 8rem) }
    .landscape { position: relative; display: block; width: 100%; height: 100% }
    @media (max-aspect-ratio: 4/5) {
      h1 { font-size: clamp(2rem, 17vw, 6rem) }
      em { display: block }
      .scene { height: 52% }
    }
  </style>
</head>
<body>
  <main>
    <header>
      <div class="brand">
        <svg aria-hidden="true" viewBox="0 0 33 33"><path fill="#ff5429" d="M0 30 15 2H22L7 30Z M10 30 23 6 27 14 18 30Z M21 30 28 17 33 30Z"/></svg>
        ALOHA
      </div>
      <h1>Coming <em>soon</em></h1>
    </header>
    <div class="scene" aria-hidden="true">
      <div class="sky">
        <svg class="birds" viewBox="810 60 116 75">
          <path fill="#285056" d="M848 88q15 0 20 9 4-7 19-7-13 3-19 12-7-9-20-14m45-19q8 0 13 5 4-5 13-6-10 5-13 10-3-6-13-9m-76 44q9 0 13 5 4-5 12-5-9 4-12 9-3-6-13-9"/>
        </svg>
      </div>
      <svg class="landscape" viewBox="0 0 1440 540" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <linearGradient id="glint" x2="0" y2="1">
            <stop stop-color="#fff5c9"/><stop offset="1" stop-color="#ffdc95" stop-opacity=".2"/>
          </linearGradient>
        </defs>
        <path fill="#fff8de" opacity=".73" d="M303 249q50-4 76-13c48-15 92 8 126 7q44-2 111 6zM826 219q39-6 80-6c38-1 95-24 133-12q58 16 125 18z"/>
        <path fill="#a5b5a0" d="M0 164Q104 153 206 236C269 248 265 222 362 259S463 271 544 297H0ZM941 297C1028 289 1054 251 1113 262S1230 173 1440 206V297Z"/>
        <path fill="#468783" d="M0 210Q90 176 201 253Q265 289 396 297H0ZM1095 297Q1148 285 1184 270C1285 264 1324 177 1440 158V297Z"/>
        <path fill="url(#glint)" d="M539 297h359l-100 7 46 3-169 6 212 4-110 7 37 5-221 6 154 7-66 7 152 4-216 7 86 6-47 7 157 8-194 7 118 11-89 8 156 9-146 9-123-18 49-14-58-6 104-9-78-16 66-6-125-9 126-11-88-4 68-7-102-12 129-8z"/>
        <path fill="#d9f4db" opacity=".65" d="M10 321l502-5-151 6 49 3zM927 330l448-7-223 9zM223 362l308-5-130 6zM848 374l341-11-158 11zM411 406l165-6-37 6z"/>
        <path fill="#207a78" d="M0 362Q195 355 447 418T929 441Q1138 383 1440 392V540H0Z"/>
        <path fill="#155f65" d="M0 398Q290 384 598 467T1140 489T1440 438V540H0Z"/>
        <path fill="#084650" d="M0 494C311 542 642 536 926 463S1262 369 1440 350V540H0Z"/>
        <path fill="#103c41" d="M0 324C177 348 155 410 320 438S561 504 715 540H0Z"/>
      </svg>
    </div>
  </main>
</body>
</html>`;
