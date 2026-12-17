# Service health report

This task uses a synthetic incident. The static checks pair each service with its status, whether services run down rows or across columns. A heading can span the table above the service names. The report can label both times in UTC or give each time its own zone. A chart can repeat those times on its axis. A bare tick cannot supply a missing update. A conflicting zone fails the check.

The offline browser checks the heading, service labels and statuses, incident ID, timeline and latency graphic at 320 and 1440 pixels. Each control specifies which problem the browser should find at each width. For example, swapping two statuses must flag both services even if the static check already failed.

The browser allows wrapped text and vertical scrolling. It checks whether text fits inside the visible area, including containers with borders. It allows one pixel for browser rounding. The controls include hidden or transparent content, rectangular inset clips and fixed content outside the viewport.

Review complex transforms, masks, overlapping content and color contrast by hand. The graphic check looks for a visible shape. A reviewer still needs to confirm that the chart and its text alternative describe the same trend. Check unfamiliar wording and screen reader behavior in context. The result says nothing about actual service health.
