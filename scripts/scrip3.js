import http from 'k6/http'
import { check, sleep } from 'k6'

export const options = {
  vus: 2,
  duration: '10s',
}

export default function () {
  const payload = JSON.stringify({
    username: 'admin@admin.com',
    password: 'admin123*',
  })

  const headers = {
    'Content-Type': 'application/json',
  }

  let res = http.post('http://di.mttechnology.com/login', payload, { headers })

  check(res, {
    'success login': (r) => r.status === 200,
  })

  sleep(0.3)
}
