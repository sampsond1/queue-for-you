export default function PayPalTipButton() {
  return <div className="paypal-tip-wrap">
    <form action="https://www.paypal.com/ncp/payment/EQPYS72CT96Z2" method="post" target="_blank" className="paypal-tip-form">
      <input className="paypal-tip-button" type="submit" value="Tip Me!" />
      <img src="https://www.paypalobjects.com/images/Debit_Credit_APM.svg" alt="Cards accepted" />
      <span className="paypal-powered">Powered by <img src="https://www.paypalobjects.com/paypal-ui/logos/svg/paypal-wordmark-color.svg" alt="PayPal" /></span>
    </form>
  </div>
}
